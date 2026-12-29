import { afterEach, beforeEach, expect, it, vi } from "vitest";

const BUNDLED = "AAAA";
const SERVER = "BBBB";
const bytes = (key: string) => Uint8Array.from(atob(key), (c) => c.charCodeAt(0));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "u" }, access_token: "t" } } }),
      getUser: async () => ({ data: { user: null } }),
    },
  },
}));

const device = (key: string) => ({
  endpoint: "https://push.example/" + key,
  expirationTime: null,
  options: { applicationServerKey: bytes(key).buffer },
  toJSON: () => ({ keys: { p256dh: "p", auth: "a" } }),
  unsubscribe: vi.fn().mockResolvedValue(true),
});

let existing: ReturnType<typeof device> | null;
let serverAnswer: () => Promise<unknown>;
const subscribe = vi.fn(async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) =>
  device(btoa(String.fromCharCode(...applicationServerKey))));

beforeEach(() => {
  vi.resetModules();
  subscribe.mockClear();
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_VAPID_PUBLIC_KEY", BUNDLED);
  const registration = { pushManager: { getSubscription: async () => existing, subscribe } };
  vi.stubGlobal("navigator", {
    serviceWorker: { ready: Promise.resolve(registration), getRegistration: async () => registration },
  });
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("window", { Notification: {}, PushManager: {} });
  vi.stubGlobal("fetch", vi.fn((url: string) =>
    url.includes("save-subscription")
      ? Promise.resolve({ ok: true, json: async () => ({ id: "device-id" }) })
      : serverAnswer()));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const connect = async () => (await import("./pushSubscription")).subscribeToPush();

it("replaces a subscription made for a key the server no longer uses", async () => {
  existing = device(BUNDLED);
  serverAnswer = async () => ({ ok: true, json: async () => ({ publicKey: SERVER }) });
  expect(await connect()).toBe("device-id");
  expect(existing.unsubscribe).toHaveBeenCalled();
  expect(subscribe.mock.calls[0][0].applicationServerKey).toEqual(bytes(SERVER));
});

it("never drops a working subscription because the server could not be asked", async () => {
  existing = device(SERVER);
  serverAnswer = () => Promise.reject(new Error("offline"));
  expect(await connect()).toBe("device-id");
  expect(existing.unsubscribe).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
});

it("connects a new device with the bundled key when the server cannot be asked", async () => {
  existing = null;
  serverAnswer = async () => ({ ok: false });
  expect(await connect()).toBe("device-id");
  expect(subscribe.mock.calls[0][0].applicationServerKey).toEqual(bytes(BUNDLED));
});
