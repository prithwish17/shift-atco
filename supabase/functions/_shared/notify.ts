import { supabase } from "./supabase.ts";
import { deliver, type Delivery } from "./push.ts";

declare const EdgeRuntime: { waitUntil(task: Promise<unknown>): void };

// Stop starting batches before the cron call times out. A single batch takes at
// most 40 seconds, well inside the 2 minute lease.
const BUDGET_MS = 45_000;

async function deliverOne(delivery: Delivery) {
  const { job, device } = delivery;
  const result = await deliver(delivery);
  // Only the worker holding this attempt may record it.
  const { error } = await supabase.from("push_deliveries").update(result)
    .eq("id", job.id).eq("state", "sending").eq("attempts", job.attempts);
  if (error) throw error;
  if (result.state === "unregistered") {
    // The endpoint must still match: the browser may have rotated it meanwhile.
    const { error } = await supabase.from("push_subscriptions").delete()
      .eq("id", device.id).eq("endpoint", device.endpoint);
    if (error) throw error;
  }
}

export async function processPush(ids?: string[]) {
  const start = Date.now();
  let processed = 0;
  let failed = 0;
  while (Date.now() - start < BUDGET_MS) {
    const { data, error } = await supabase.rpc("claim_push_jobs", { ids: ids ?? null });
    if (error) throw error;
    const jobs = data as Delivery[];
    for (let i = 0; i < jobs.length; i += 5) {
      const results = await Promise.allSettled(jobs.slice(i, i + 5).map(deliverOne));
      for (const result of results) {
        // The lease expires and the job is picked up again.
        if (result.status === "rejected") {
          failed++;
          console.error("[push] Outcome not saved:", (result.reason as Error)?.message);
        }
      }
    }
    processed += jobs.length;
    if (ids) {
      if (!jobs.length) break;
      continue;
    }
    // An empty batch can still have retired expired jobs, so ask whether any are left.
    const { data: more, error: dueError } = await supabase.rpc("notification_queue_has_due_work");
    if (dueError) throw dueError;
    if (!more) break;
  }
  return { processed, failed };
}

interface NotifyParams {
  user_ids: string[];
  title: string;
  body: string;
  url?: string;
  category: string;
  metadata?: Record<string, unknown>;
  /** Identifies the event. A second notification with the same key is dropped. */
  dedupeKey?: string;
}

export async function notifyUsers(
  { user_ids, title, body, url, category, metadata, dedupeKey }: NotifyParams,
) {
  // "source" and "dedupe_key" steer the queue trigger, so callers cannot set them.
  const { source: _source, dedupe_key: _key, ...details } = metadata ?? {};
  const rows = [...new Set(user_ids)].map((user_id) => ({
    id: crypto.randomUUID(),
    user_id,
    title,
    body,
    category,
    metadata: { ...details, url: url || "/", ...(dedupeKey ? { dedupe_key: dedupeKey } : {}) },
  }));
  if (!rows.length) return { inApp: 0 };
  // The database trigger enqueues even when the recipient opted out of the inbox.
  const { error, data } = await supabase.from("notifications").insert(rows).select("id");
  if (error) throw error;
  const dispatch = async () => {
    if (category === "push_test") await new Promise((resolve) => setTimeout(resolve, 10100));
    await processPush(rows.map((row) => row.id));
  };
  const task = dispatch().catch(() => console.error("Immediate dispatch failed. Queued for cron."));
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(task);
  else await task;
  return { inApp: data.length };
}
