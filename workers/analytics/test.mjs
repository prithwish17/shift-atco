import test from "node:test";
import assert from "node:assert/strict";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import worker, { Reports } from "./index.mjs";

const { publicKey, privateKey } = await generateKeyPair("RS256");
const issuer = "https://example.cloudflareaccess.com";
const origin = "https://atcora.in";
const env = {
  ALLOWED_ORIGINS: origin, FREE_ONLY: "confirmed",
  ACCESS_TEAM_DOMAIN: "example.cloudflareaccess.com", ACCESS_AUD: "access-app", ACCESS_EMAIL: "admin@example.com",
  POSTHOG_PROJECT_ID: "123", SENTRY_PROJECT_ID: "567", SENTRY_ORG: "example",
  POSTHOG_API_KEY: "posthog-test", SENTRY_TOKEN: "sentry-test",
};
function token(email = env.ACCESS_EMAIL, exp = "1h", iss = issuer, aud = env.ACCESS_AUD) {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: "RS256", kid: "test" }).setSubject("test")
    .setAudience([aud]).setIssuer(iss).setIssuedAt().setExpirationTime(exp).sign(privateKey);
}
function request(jwt, source = origin, path = "/api/report") {
  return new Request("https://atcora-analytics.atcora.workers.dev" + path, {
    headers: { ...(source && { Origin: source }), ...(jwt && { "Cf-Access-Jwt-Assertion": jwt }) },
  });
}
test("verifies Access identity and app audience before any report, with no Supabase calls", async t => {
  const key = { ...await exportJWK(publicKey), kid: "test" };
  const keys = t.mock.method(globalThis, "fetch", async url => {
    assert.equal(String(url), issuer + "/cdn-cgi/access/certs");
    return Response.json({ keys: [key] });
  });
  const jwt = await token();
  const calls = [];
  const config = { ...env, REPORTS: { idFromName: name => name, get: () => ({
    fetch: async (...args) => { calls.push(args); return Response.json({ ok: true }); },
  }) } };
  assert.equal((await worker.fetch(request(jwt, "https://other.example"), config)).status, 403);
  assert.equal((await worker.fetch(request(jwt), { ...config, FREE_ONLY: "" })).status, 503);
  assert.equal((await worker.fetch(request(jwt), { ...config, ACCESS_EMAIL: "" })).status, 403);
  const old = request();
  old.headers.set("Authorization", "Bearer " + jwt);
  assert.equal((await worker.fetch(old, config)).status, 403);
  for (const invalid of ["missing", await token("other@example.com"), await token(undefined, 1),
      await token(undefined, "1h", "other"), await token(undefined, "1h", issuer, "wrong")]) {
    assert.equal((await worker.fetch(request(invalid), config)).status, 403);
  }
  const bridge = await worker.fetch(request(jwt, null, "/connect"), config);
  assert.equal(bridge.status, 200);
  // Setup problems are explained in the sign-in window instead of a blank page.
  for (const [jwtFor, change, status, text] of [
    [jwt, { FREE_ONLY: "" }, 503, "FREE_ONLY"],
    [jwt, { ACCESS_TEAM_DOMAIN: "example.com" }, 403, "ACCESS_TEAM_DOMAIN"],
    [null, {}, 403, "not enabled"],
    [await token("other@example.com"), {}, 403, "ACCESS_EMAIL"],
    [await token(undefined, "1h", issuer, "wrong"), {}, 403, "ACCESS_AUD"],
  ]) {
    const page = await worker.fetch(request(jwtFor, null, "/connect"), { ...config, ...change });
    assert.equal(page.status, status);
    const body = await page.text();
    assert.ok(body.includes(text), body);
    assert.ok(!body.includes("@"));
  }
  assert.equal((await worker.fetch(request(jwt, null, "/connect"), { ...config, FREE_ONLY: "confirmed\n",
    ACCESS_TEAM_DOMAIN: issuer + "/\n", ACCESS_AUD: " access-app\n" })).status, 200);
  assert.equal((await bridge.text()).includes(jwt), false);
  assert.equal(calls.length, 0);
  const response = await worker.fetch(request(jwt), config);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("access-control-allow-origin"), origin);
  assert.equal(response.headers.get("access-control-allow-credentials"), "true");
  assert.deepEqual(calls, [["https://internal/report"]]);
  assert.equal(keys.mock.callCount(), 1);
});

test("shares refreshes, limits reads during failures, drops private data and expires stale records", async t => {
  const storage = new Map();
  storage.put = storage.set;
  const cache = new Reports({ storage }, env);
  const key = "a".repeat(32);
  const clock = t.mock.method(Date, "now", () => 1700000000000);
  let down = false;
  const upstream = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.redirect, "manual");
    const host = new URL(url).hostname;
    if (host === "us.posthog.com") {
      assert.equal(options.headers.Authorization, "Bearer posthog-test");
      if (down) return new Response("private", { status: 429 });
      return Response.json({ results: [
        [key, "roster", "Android", 1700000000, null,null,null,null],
        [key, "private", "Android", 1700000000, null,null,null,null],
        [key, "vitals", "Mac", 1700000000, 1010,null,0,100],
      ] });
    }
    assert.equal(host, "sentry.io");
    assert.equal(options.headers.Authorization, "Bearer sentry-test");
    return Response.json([{ shortId: "APP-A", lastSeen: "2026-01-01T00:00:00Z", title: "private" }]);
  });
  const group = await Promise.all(Array.from({ length: 12 }, () => cache.fetch()));
  const first = await group[0].json();
  assert.equal(first.posthog.data.rows.length, 2);
  assert.equal(first.sentry.data[0].id, "APP-A");
  assert.ok(!JSON.stringify(first).includes("private"));
  const restarted = new Reports({ storage }, env);
  assert.deepEqual(await (await restarted.fetch()).json(), first);
  assert.equal(upstream.mock.callCount(), 2);
  down = true;
  clock.mock.mockImplementation(() => first.next + 1);
  const stale = await (await restarted.fetch()).json();
  assert.equal(stale.posthog.stale, true);
  assert.deepEqual(stale.errors, { posthog: "http_429" });
  assert.ok(!JSON.stringify(stale).includes("private"));
  assert.equal(stale.sentry.stale, false);
  await restarted.fetch();
  assert.equal(upstream.mock.callCount(), 4);
  clock.mock.mockImplementation(() => first.next + 6 * 3600000);
  assert.equal((await (await restarted.fetch()).json()).posthog, null);
  assert.equal(upstream.mock.callCount(), 6);
});

test("retries only the failed source after five minutes", async t => {
  const storage = new Map();
  storage.put = storage.set;
  const cache = new Reports({ storage }, env);
  const start = 1700000000000;
  const clock = t.mock.method(Date, "now", () => start);
  let down = true;
  const hosts = [];
  t.mock.method(globalThis, "fetch", async url => {
    const { hostname } = new URL(url);
    hosts.push(hostname);
    if (hostname === "sentry.io") return Response.json([]);
    return down ? new Response(null, { status: 401 }) : Response.json({ results: [] });
  });
  const failed = await (await cache.fetch()).json();
  assert.deepEqual(failed.errors, { posthog: "http_401" });
  assert.equal(failed.next, start + 300000);
  down = false;
  clock.mock.mockImplementation(() => start + 300001);
  const fixed = await (await cache.fetch()).json();
  assert.equal(fixed.errors, undefined);
  assert.equal(fixed.posthog.updated, start + 300001);
  assert.equal(fixed.sentry.updated, start);
  assert.equal(fixed.next, start + 1800000);
  assert.deepEqual(hosts, ["us.posthog.com", "sentry.io", "us.posthog.com"]);
});
