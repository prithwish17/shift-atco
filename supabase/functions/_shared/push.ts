import { createECDH, createPrivateKey } from "node:crypto";
import webpush from "npm:web-push@3.6.7";
import { Buffer } from "node:buffer";

let cachedKeys: { publicKey: string; privateKey: string; subject: string } | undefined;
export function pushKeys() {
  if (cachedKeys) return cachedKeys;
  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY")?.trim();
  const bytes = Buffer.from(Deno.env.get("VAPID_PRIVATE_KEY")?.trim() || "", "base64url");
  const raw = bytes.length === 32 ? bytes : Buffer.from(
    createPrivateKey({ key: bytes, type: "pkcs8", format: "der" }).export({ format: "jwk" }).d!,
    "base64url",
  );
  const signer = createECDH("prime256v1");
  signer.setPrivateKey(raw);
  if (!publicKey || signer.getPublicKey().toString("base64url") !== publicKey) {
    throw new Error("Invalid VAPID configuration");
  }
  const subject = Deno.env.get("VAPID_SUBJECT")?.trim() || "mailto:admin@atcora.in";
  cachedKeys = { publicKey, privateKey: raw.toString("base64url"), subject };
  return cachedKeys;
}

export interface Delivery {
  job: {
    id: string;
    notification_id: string;
    category: string;
    attempts: number;
    expires_at: string;
    receipt_token: string;
    payload: { title: string; body?: string; url?: string };
  };
  device: { id: string; endpoint: string; p256dh: string; auth_key: string };
}

export function allowedEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.port && !url.username && !url.password &&
      /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com)$/i
        .test(url.hostname);
  } catch {
    return false;
  }
}

const BACKOFF = [30, 120, 300, 900, 1800, 3600];

/** Keep trying, at most an hour apart, until the message is no longer useful. */
export function retry(attempts: number, expires: number, reason: string, after?: string | null, minimum = 0) {
  const now = Date.now();
  const wait = after ? (Number.isFinite(Number(after)) ? Number(after) * 1000 : Date.parse(after) - now) : 0;
  const backoff = BACKOFF[Math.min(Math.max(attempts, 1), BACKOFF.length) - 1];
  let next = now + Math.max(wait || 0, Math.max(backoff, minimum) * 1000);
  // One last try just before it expires, unless the service asked for longer.
  if (next >= expires && !(wait > 0) && expires - now > 120_000) next = expires - 60_000;
  if (next >= expires) return { state: "failed", last_error: reason };
  return { state: "queued", next_attempt_at: new Date(next).toISOString(), last_error: reason };
}

const URGENT = ["duty_change", "duty_exchange", "ope_reminder", "ba_test_selected", "push_test"];
const cut = (text: string | undefined, max: number) => {
  const chars = [...(text ?? "")];
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : chars.join("");
};

/** Push services reject more than 4096 encrypted bytes, and Indic text uses 3 bytes a letter. */
export function encodeMessage(job: Delivery["job"]) {
  const { title, body, url } = job.payload;
  const build = (limit: number) =>
    JSON.stringify({
      title: cut(title, 120),
      body: cut(body, limit),
      url: (url?.length ?? 0) <= 500 ? url : "/",
      tag: job.notification_id,
      receipt: job.receipt_token,
    });
  let limit = 800;
  let message = build(limit);
  while (new TextEncoder().encode(message).length > 3800 && limit > 50) message = build(limit = limit >> 1);
  return message;
}

export async function deliver({ job, device }: Delivery, transport = fetch) {
  const expires = Date.parse(job.expires_at);
  const ttl = Math.floor((expires - Date.now()) / 1000);
  if (ttl <= 0) return { state: "expired" };
  if (!allowedEndpoint(device.endpoint)) return { state: "failed", last_error: "Unsupported push endpoint" };
  let vapidDetails;
  try {
    vapidDetails = pushKeys();
  } catch {
    return retry(job.attempts, expires, "Push configuration: the VAPID keys are missing or do not match", null, 1800);
  }

  let request;
  try {
    request = webpush.generateRequestDetails(
      {
        endpoint: device.endpoint,
        keys: { p256dh: device.p256dh, auth: device.auth_key },
      },
      encodeMessage(job),
      {
        TTL: ttl,
        urgency: URGENT.includes(job.category) ? "high" : "normal",
        topic: job.notification_id.replaceAll("-", ""),
        vapidDetails,
      },
    );
  } catch {
    return { state: "failed", last_error: "Invalid push keys or payload" };
  }
  try {
    const response = await transport(device.endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: request.headers,
      body: new Uint8Array(Buffer.from(request.body)),
    });
    void response.body?.cancel().catch(() => {});
    if (response.ok) return { state: "accepted", accepted_at: new Date().toISOString(), last_error: null };
    const reason = "Push service HTTP " + response.status;
    if ([404, 410].includes(response.status)) return { state: "unregistered", last_error: reason };
    // Our key or clock is wrong, not the message. It can be fixed while this waits.
    if (response.status === 401 || response.status === 403) {
      return retry(job.attempts, expires, "Push configuration refused, HTTP " + response.status, null, 1800);
    }
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      return retry(job.attempts, expires, reason, response.headers.get("retry-after"));
    }
    return { state: "failed", last_error: reason };
  } catch {
    return retry(job.attempts, expires, "Push service unreachable");
  }
}
