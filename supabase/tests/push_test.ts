import { strict as assert } from "node:assert";
import webpush from "npm:web-push@3.6.7";
import { deliver, type Delivery, encodeMessage, retry } from "../functions/_shared/push.ts";

Deno.test("Web Push uses encrypted VAPID requests and classifies provider responses", async () => {
  const pair = webpush.generateVAPIDKeys();
  Deno.env.set("VAPID_PUBLIC_KEY", pair.publicKey);
  Deno.env.set("VAPID_PRIVATE_KEY", pair.privateKey);
  Deno.env.set("VAPID_SUBJECT", "mailto:test@example.org");
  const input: Delivery = {
    job: {
      id: crypto.randomUUID(),
      notification_id: crypto.randomUUID(),
      category: "duty_change",
      attempts: 1,
      expires_at: new Date(Date.now() + 7200000).toISOString(),
      receipt_token: crypto.randomUUID(),
      payload: { title: "Only a test" },
    },
    device: {
      id: crypto.randomUUID(),
      endpoint: "https://fcm.googleapis.com/fcm/send/example",
      p256dh: webpush.generateVAPIDKeys().publicKey,
      auth_key: "aaaaaaaaaaaaaaaaaaaaaa",
    },
  };
  for (
    const [status, state] of [
      [201, "accepted"],
      [404, "unregistered"],
      [410, "unregistered"],
      [400, "failed"],
      // A wrong key is ours to fix, so the message waits instead of being lost.
      [401, "queued"],
      [403, "queued"],
      [429, "queued"],
      [503, "queued"],
    ] as const
  ) {
    let request: Request | undefined;
    const response = await deliver(input, async (url, init) => {
      request = new Request(url, init);
      return new Response(null, { status });
    });
    assert.equal(response.state, state);
    assert.ok(request);
    assert.match(request.headers.get("authorization")!, /^vapid /);
    assert.equal(request.headers.get("content-encoding"), "aes128gcm");
    assert.equal(request.headers.get("urgency"), "high");
    assert.ok(Number(request.headers.get("ttl")) > 7000);
    assert.ok(!(await request.text()).includes("Only a test"));
  }
  input.device.endpoint = "https://fcm.googleapis.com.invalid/";
  assert.equal((await deliver(input)).state, "failed");
});

Deno.test("Retries back off, respect Retry-After and continue until the message expires", () => {
  const day = Date.now() + 86_400_000;
  const wait = (r: ReturnType<typeof retry>) => Math.round((Date.parse(r.next_attempt_at!) - Date.now()) / 1000);
  assert.deepEqual([1, 2, 3, 6, 50].map((n) => wait(retry(n, day, "busy"))), [30, 120, 300, 3600, 3600]);
  assert.equal(wait(retry(1, day, "busy", "600")), 600);
  assert.equal(wait(retry(1, day, "busy", new Date(Date.now() + 900_000).toUTCString())) >= 898, true);
  assert.equal(wait(retry(4, day, "busy", "5")), 900);
  assert.equal(wait(retry(1, day, "busy", "nonsense")), 30);
  // The last attempt lands just before expiry rather than being given up.
  assert.equal(wait(retry(9, Date.now() + 1_800_000, "busy")), 1740);
  assert.equal(retry(9, Date.now() + 90_000, "busy").state, "failed");
  assert.equal(retry(1, Date.now() + 60_000, "busy", "180").state, "failed");
});

Deno.test("Long messages in any script stay within the push size limit", () => {
  const job = {
    id: "a", notification_id: crypto.randomUUID(), category: "general", attempts: 1,
    expires_at: "", receipt_token: crypto.randomUUID(),
    payload: { title: "ছুটি".repeat(200), body: "আপনার ছুটি অনুমোদিত 🎉".repeat(500), url: "/employee" },
  };
  const text = encodeMessage(job);
  assert.ok(new TextEncoder().encode(text).length <= 3800);
  assert.equal(JSON.parse(text).url, "/employee");
});

Deno.test("One unsaved result does not strand the batch, and dead devices are removed", async () => {
  Deno.env.set("SUPABASE_URL", "https://project.example.org");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test");
  const keys = webpush.generateVAPIDKeys().publicKey;
  const jobs = ["one", "two", "gone"].map((name) => ({
    job: {
      id: name, notification_id: crypto.randomUUID(), category: "general", attempts: 1,
      expires_at: new Date(Date.now() + 7200000).toISOString(), receipt_token: crypto.randomUUID(),
      payload: { title: name },
    },
    device: { id: "device-" + name, endpoint: "https://fcm.googleapis.com/" + name, p256dh: keys, auth_key: "aaaaaaaaaaaaaaaaaaaaaa" },
  }));
  const saved: string[] = [];
  const deleted: string[] = [];
  let claims = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "fcm.googleapis.com") return new Response(null, { status: url.pathname === "/gone" ? 410 : 201 });
    if (url.pathname.endsWith("/claim_push_jobs")) return Response.json(claims++ ? [] : jobs);
    // Still due after an empty claim once, then drained.
    if (url.pathname.endsWith("/notification_queue_has_due_work")) return Response.json(claims < 3);
    if (init?.method === "DELETE") deleted.push(url.searchParams.get("id")!);
    if (init?.method === "PATCH") {
      const id = url.searchParams.get("id")!;
      if (id === "eq.one") return Response.json({ message: "database busy" }, { status: 400 });
      assert.equal(url.searchParams.get("attempts"), "eq.1");
      saved.push(id + ":" + JSON.parse(String(init.body)).state);
    }
    return new Response(null, { status: 204 });
  };
  try {
    const { processPush } = await import("../functions/_shared/notify.ts");
    assert.deepEqual(await processPush(), { processed: 3, failed: 1 });
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(saved.sort(), ["eq.gone:unregistered", "eq.two:accepted"]);
  assert.deepEqual(deleted, ["eq.device-gone"]);
  assert.equal(claims, 3);
});

Deno.test("Reminders missed on a failed day are sent on the next run, once", async () => {
  Deno.env.set("SUPABASE_URL", "https://project.example.org");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test");
  const { daysMissed, dueDays, dueThreshold } = await import("../functions/_shared/catchUp.ts");
  const now = Date.now();
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  assert.deepEqual([null, ago(0), ago(1), ago(2), ago(30)].map((d) => daysMissed(d, now)), [0, 0, 0, 1, 3]);
  assert.deepEqual(dueDays([3, 1], 0), [{ threshold: 3, daysLeft: 3 }, { threshold: 1, daysLeft: 1 }]);
  assert.deepEqual(dueDays([30, 15], 1).map((d) => d.daysLeft), [30, 29, 15, 14]);
  // Nearest reminder wins, and nothing is sent for a date already past.
  assert.equal(dueThreshold(1, [3, 1], 3), 1);
  assert.equal(dueThreshold(-1, [3, 1], 3), null);
});

Deno.test("A reminder that cannot be saved is stored for the worker, not dropped", async () => {
  Deno.env.set("SUPABASE_URL", "https://project.example.org");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test");
  const { tryNotify } = await import("../functions/_shared/catchUp.ts");
  const params = { user_ids: ["u"], title: "Expiry", body: "Soon", category: "license_expiry", url: "/x", dedupeKey: "k" };
  const original = globalThis.fetch;
  const run = async (code: string, storeStatus: number) => {
    const stored: Record<string, unknown>[] = [];
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname.endsWith("/notifications")) return Response.json({ code, message: "no" }, { status: 400 });
      stored.push(...JSON.parse(String(init!.body)));
      return new Response(storeStatus === 201 ? null : "{}", { status: storeStatus });
    };
    try {
      return { ok: await tryNotify(params), stored };
    } finally {
      globalThis.fetch = original;
    }
  };
  const saved = await run("57014", 201);
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.stored[0].metadata, { url: "/x", dedupe_key: "k" });
  assert.equal((await run("57014", 400)).ok, false);
  // The account was deleted: nobody to tell, nothing to store.
  assert.deepEqual(await run("23503", 201), { ok: true, stored: [] });
});
