import { supabase } from "./supabase.ts";
import { notifyUsers } from "./notify.ts";

const MAX_CATCH_UP_DAYS = 3;

/** Whole days skipped since the last successful run, given when it ran. */
export function daysMissed(lastSuccess: string | null | undefined, now = Date.now()) {
  // Without any history there is nothing to catch up on.
  if (!lastSuccess) return 0;
  const days = Math.round((now - Date.parse(lastSuccess)) / 86_400_000) - 1;
  return Math.min(Math.max(days, 0), MAX_CATCH_UP_DAYS);
}

/**
 * Reminders go out on exact days (30, 15, ...). If the job did not succeed on
 * such a day, the reminder is due on the next run instead of never.
 */
export async function missedDays(jobName: string) {
  const { data, error } = await supabase.from("api_call_logs").select("created_at")
    .eq("job_name", jobName).eq("status", "success").order("created_at", { ascending: false }).limit(1);
  if (error) throw error;
  return daysMissed(data?.[0]?.created_at);
}

/** The reminder a date with this many days left should trigger, if any. */
export function dueThreshold(daysLeft: number, thresholds: number[], missed: number) {
  const due = thresholds.filter((t) => daysLeft >= 0 && t >= daysLeft && t - daysLeft <= missed);
  return due.length ? Math.min(...due) : null;
}

/** [threshold, actual days left] pairs to look up today. */
export function dueDays(thresholds: number[], missed: number) {
  const pairs: { threshold: number; daysLeft: number }[] = [];
  for (let daysLeft = Math.max(...thresholds); daysLeft >= 0; daysLeft--) {
    const threshold = dueThreshold(daysLeft, thresholds, missed);
    if (threshold !== null) pairs.push({ threshold, daysLeft });
  }
  return pairs;
}

/** One bad recipient must not stop everybody after them. */
export async function tryNotify(params: Parameters<typeof notifyUsers>[0]) {
  try {
    await notifyUsers(params);
    return true;
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    console.error(`[notify] ${params.category} ${params.dedupeKey ?? ""}:`, message);
    // The account no longer exists, so there is nobody left to tell.
    if (code === "23503") return true;
    // Hand it to the worker, which retries stored failures every run.
    const { error: lost } = await supabase.from("notification_failures").insert(params.user_ids.map((user_id) => ({
      user_id,
      title: params.title,
      body: params.body,
      category: params.category,
      metadata: {
        ...params.metadata,
        url: params.url || "/",
        ...(params.dedupeKey ? { dedupe_key: params.dedupeKey } : {}),
      },
      error: message ?? "Unknown error",
    })));
    return !lost;
  }
}
