import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

it("reports only successful display and actual taps, and keeps navigation on Atcora", async () => {
  const events: Record<string, (event: unknown) => void> = {};
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const openWindow = vi.fn();
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  const self = {
    addEventListener: (type: string, cb: (event: unknown) => void) => {
      events[type] = cb;
    },
    location: { origin: "https://atcora.in" },
    registration: { showNotification },
    clients: { matchAll: async () => [], openWindow },
  };
  runInNewContext(readFileSync("public/sw.js", "utf8"), { self, URL, fetch, AbortSignal });
  let pending: Promise<unknown>;
  const waitUntil = (p: Promise<unknown>) => {
    pending = p;
  };
  const data = { json: () => ({ title: "Test", url: "https://example.org", receipt: "one", tag: "tag" }) };
  events.push({ data, waitUntil });
  await pending!;
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ token: "one", opened: false });
  events.notificationclick({
    notification: { close: vi.fn(), data: showNotification.mock.calls[0][1].data },
    waitUntil,
  });
  await pending!;
  expect(openWindow).toHaveBeenCalledWith("https://atcora.in/");
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ token: "one", opened: true });
  showNotification.mockRejectedValueOnce(Error("blocked"));
  events.push({ data, waitUntil });
  await expect(pending!).rejects.toThrow("blocked");
  expect(fetch).toHaveBeenCalledTimes(2);
});

function worker(fetch: ReturnType<typeof vi.fn>, extra: object = {}) {
  const events: Record<string, (event: unknown) => void> = {};
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const postMessage = vi.fn();
  const self = {
    addEventListener: (type: string, cb: (event: unknown) => void) => {
      events[type] = cb;
    },
    location: { origin: "https://atcora.in" },
    registration: { showNotification, ...extra },
    clients: { matchAll: async () => [{ url: "https://atcora.in/", postMessage }] },
  };
  runInNewContext(readFileSync("public/sw.js", "utf8"), { self, URL, fetch, AbortSignal });
  const fire = async (type: string, event: object) => {
    let pending: Promise<unknown> = Promise.resolve();
    events[type]({ ...event, waitUntil: (p: Promise<unknown>) => { pending = p; } });
    await pending;
  };
  return { fire, showNotification, postMessage };
}

const subscription = (name: string) => ({
  options: { applicationServerKey: "old-key" },
  toJSON: () => ({ endpoint: "https://push.example/" + name, keys: { p256dh: name + "-key", auth: name + "-auth" } }),
});

it("registers the replacement when the browser drops a subscription, retrying a failed save", async () => {
  const subscribe = vi.fn().mockResolvedValue(subscription("new"));
  const fetch = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ publicKey: "server-key" }) })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ok: true });
  const sw = worker(fetch, { pushManager: { subscribe } });
  await sw.fire("pushsubscriptionchange", { oldSubscription: subscription("old") });
  expect(subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: "server-key" });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls[2][0]).toContain("/rpc/rotate_push_subscription");
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({
    old_endpoint: "https://push.example/old", old_auth: "old-auth",
    new_endpoint: "https://push.example/new", new_p256dh: "new-key", new_auth: "new-auth",
  });
});

it("asks an open app to reconnect when the browser does not name the old subscription", async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  const sw = worker(fetch);
  await sw.fire("pushsubscriptionchange", { newSubscription: subscription("new") });
  expect(fetch).not.toHaveBeenCalled();
  expect(sw.postMessage).toHaveBeenCalledWith({ type: "PUSH_RECONNECT" });
});

it("replaces a re-sent message instead of showing it twice, and still shows a malformed one", async () => {
  const sw = worker(vi.fn().mockResolvedValue({ ok: true }));
  const data = { json: () => ({ title: "Duty changed", tag: "n1" }) };
  await sw.fire("push", { data });
  await sw.fire("push", { data });
  expect(sw.showNotification.mock.calls.map(([, options]) => options.tag)).toEqual(["n1", "n1"]);
  await sw.fire("push", { data: { json: () => { throw new SyntaxError(); }, text: () => "plain" } });
  expect(sw.showNotification).toHaveBeenLastCalledWith("Atcora Notification", expect.objectContaining({ body: "plain" }));
  await sw.fire("push", { data: null });
  expect(sw.showNotification).toHaveBeenCalledTimes(4);
});
