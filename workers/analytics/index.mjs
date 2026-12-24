import { createRemoteJWKSet, jwtVerify } from "jose";

const keys = new Map();
function teamKeys(issuer) {
  if (!keys.has(issuer)) {
    keys.set(issuer, createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer)));
  }
  return keys.get(issuer);
}

// Pasted secrets often carry spaces or a line break.
const clean = value => (value || "").trim();

// Returns the reason for a refusal, or nothing when access is allowed.
async function refusal(token, env) {
  const team = clean(env.ACCESS_TEAM_DOMAIN).toLowerCase().replace(/^https:\/\//, "").replace(/\/$/, "");
  const audience = clean(env.ACCESS_AUD);
  const email = clean(env.ACCESS_EMAIL).toLowerCase();
  if (!audience || !email || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team)) {
    return "The Worker secrets ACCESS_TEAM_DOMAIN, ACCESS_AUD or ACCESS_EMAIL are missing or invalid.";
  }
  if (!token || token.length > 16384) return "Cloudflare Access is not enabled for this address.";
  const issuer = "https://" + team;
  try {
    const { payload } = await jwtVerify(token, teamKeys(issuer), {
      algorithms: ["RS256"], issuer, audience,
      requiredClaims: ["exp", "sub", "iat", "email"],
    });
    if (typeof payload.email === "string" && payload.email.toLowerCase() === email) return;
    return "This email address does not match the Worker secret ACCESS_EMAIL.";
  } catch { return "The sign-in could not be verified. Check the Worker secrets ACCESS_AUD and ACCESS_TEAM_DOMAIN, then sign in again."; }
}

// Keep the Access cookie first-party in this window. Only send report data to
// the exact dashboard window that opened it, never credentials or raw JWTs.
function bridge(origins, headers) {
  const nonce = crypto.randomUUID();
  headers["Content-Type"] = "text/html; charset=utf-8";
  headers["Content-Security-Policy"] = "default-src 'none'; script-src 'nonce-" + nonce + "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";
  return new Response(`<!doctype html><meta charset="utf-8"><title>ATCORA Analytics</title>
    <h2>Cloudflare Access verified</h2><p id="status">Loading the report…</p>
    <script nonce="${nonce}">
    const allowed = ${JSON.stringify(origins)};
    const show = text => { document.getElementById("status").textContent = text; };
    let pending;
    async function read() {
      try {
        const response = await fetch("/api/report", {redirect:"error", cache:"no-store"});
        return { status: response.status, report: response.ok ? await response.json() : null };
      } catch { return { status: 0, report: null }; }
    }
    const load = () => pending ??= read().finally(() => { pending = undefined; });
    if (!window.opener) show("Return to ATCORA and click Connect again.");
    else {
      window.addEventListener("message", async event => {
        if (event.source !== window.opener || !allowed.includes(event.origin) ||
            event.data?.type !== "atcora:request") return;
        event.source.postMessage({type:"atcora:response", id:event.data.id, ...await load()}, event.origin);
      });
      // Deliver the first report now. A phone can suspend this window once it is left.
      load().then(result => {
        for (const origin of allowed) window.opener?.postMessage({type:"atcora:ready", ...result}, origin);
        show(result.report ? "Report sent. Return to ATCORA and keep this window open for automatic updates."
          : "The report could not be loaded (" + (result.status || "network error") + "). Return to ATCORA and try again later.");
      });
    }
    </script>`, { headers });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", Vary: "Origin" };
    const reject = status => new Response(null, { headers, status });
    const url = new URL(request.url);
    const origins = env.ALLOWED_ORIGINS.split(",");
    if (origin && origin !== url.origin && !origins.includes(origin)) return reject(403);
    if (origin && origins.includes(origin)) {
      headers["Access-Control-Allow-Origin"] = origin;
      headers["Access-Control-Allow-Credentials"] = "true";
    }
    if (!["/api/report", "/connect"].includes(url.pathname) || url.search) return reject(404);
    if (request.method !== "GET") return reject(405);
    // Explain setup problems in the sign-in window, which would otherwise be blank.
    const explain = (status, reason) => url.pathname === "/connect"
      ? new Response("ATCORA Analytics is not connected.\n\n" + reason, { status,
        headers: { ...headers, "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" } })
      : reject(status);
    if (clean(env.FREE_ONLY) !== "confirmed") return explain(503, "The Worker secret FREE_ONLY is not set to confirmed.");
    const refused = await refusal(request.headers.get("Cf-Access-Jwt-Assertion"), env);
    if (refused) return explain(403, refused);
    if (url.pathname === "/connect") return bridge(origins, headers);
    try {
      // All regions use a single cache. Never forward the Access assertion.
      const object = env.REPORTS.get(env.REPORTS.idFromName("team-v1"));
      const response = await object.fetch("https://internal/report");
      if (!response.ok) return reject(503);
      return new Response(response.body, { headers: { ...headers, "Content-Type": "application/json" } });
    } catch { return reject(503); }
  },
};

// Collapse repeated visits. Retain distinct Web Vitals measurements by day.
const query = `SELECT distinct_id, properties.kind, properties.platform, max(toUnixTimestamp(timestamp)),
 properties.LCP, properties.INP, properties.CLS, properties.TTFB
FROM events WHERE event = 'atcora_monitor' AND timestamp >= now() - INTERVAL 7 DAY
GROUP BY distinct_id, properties.kind, properties.platform, properties.LCP, properties.INP, properties.CLS, properties.TTFB,
 if(properties.kind = 'vitals', toDate(timestamp), toDate('2000-01-01'))
ORDER BY max(toUnixTimestamp(timestamp)) DESC LIMIT 10000`;

// Only send fixed status codes to the dashboard. Never expose upstream bodies or credentials.
class ReportFailure extends Error {}

async function provider(url, token, body) {
  if (!token) throw new ReportFailure("missing_credential");
  const response = await fetch(url, {
    method: body ? "POST" : "GET", redirect: "manual", signal: AbortSignal.timeout(12000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  // Workers do not support redirect: "error" on this compatibility date.
  // Reject every non-2xx response without forwarding Authorization to another URL.
  if (!response.ok) throw new ReportFailure("http_" + response.status);
  try { return await response.json(); }
  catch { throw new ReportFailure("invalid_json"); }
}

const signals = new Set(["home", "roster", "leave", "exchange", "night", "availability", "hours", "sarc",
  "attendance", "announcements", "duties", "installed", "standalone", "vitals", "error"]);
const devices = new Set(["Android", "iOS", "Windows", "Mac", "Other"]);
async function posthog(env) {
  const project = clean(env.POSTHOG_PROJECT_ID);
  if (!/^\d+$/.test(project)) throw new ReportFailure("invalid_project");
  const region = env.POSTHOG_REGION === "eu" ? "eu" : "us";
  const result = await provider(`https://${region}.posthog.com/api/projects/${project}/query/`,
    env.POSTHOG_API_KEY, { query: { kind: "HogQLQuery", query } });
  if (!Array.isArray(result.results) || result.error || result.results.length > 10000) throw new ReportFailure("invalid_query_result");
  const rows = [];
  for (const row of result.results) {
    if (!Array.isArray(row) || row.length !== 8) throw new ReportFailure("invalid_row");
    const [key, signal, device, seconds, ...values] = row;
    if (typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key) || !signals.has(signal) ||
        !devices.has(device) || !Number.isSafeInteger(Number(seconds)) || Number(seconds) <= 0) continue;
    rows.push([key, signal, device, Number(seconds), ...values.map(v =>
      signal === "vitals" && (typeof v === "number" || typeof v === "string" && v !== "") &&
      Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null)]);
  }
  return { rows, truncated: result.results.length === 10000 || Boolean(result.hasMore) };
}

async function sentry(env) {
  const org = clean(env.SENTRY_ORG);
  if (!/^[a-z0-9-]+$/.test(org) || !/^\d+$/.test(env.SENTRY_PROJECT_ID)) throw new ReportFailure("invalid_project");
  const url = new URL(`https://sentry.io/api/0/organizations/${org}/issues/`);
  url.search = new URLSearchParams({ project: env.SENTRY_PROJECT_ID, statsPeriod: "7d",
    query: "is:unresolved issue.category:error", sort: "date", limit: "25" });
  const issues = await provider(url, env.SENTRY_TOKEN);
  if (!Array.isArray(issues)) throw new ReportFailure("invalid_issue_list");
  // Exclude issue messages, user details, tags and stack traces.
  return issues.slice(0, 25).map(issue => ({
    id: /^[A-Z0-9_-]{1,64}$/i.test(issue.shortId) ? String(issue.shortId) : "Issue",
    lastSeen: Date.parse(issue.lastSeen) || null,
  }));
}

const TTL = 30 * 60 * 1000;
// Recover soon after a failure or a corrected secret, without rereading a healthy source.
const RETRY = 5 * 60 * 1000;
const MAX_AGE = 6 * 60 * 60 * 1000;
export class Reports {
  constructor(state, env) {
    this.storage = state.storage;
    this.env = env;
  }

  async fetch() {
    // Coalesce simultaneous cold starts, including failed refreshes.
    this.pending ??= this.snapshot().finally(() => { this.pending = undefined; });
    return new Response(await this.pending);
  }

  async snapshot() {
    const now = Date.now();
    const previous = await this.storage.get("snapshot");
    // Discard only the old failed snapshot whose requests never left the Worker.
    if (previous && previous.next > now && previous.schema === 2) return previous.body;
    const old = previous ? JSON.parse(previous.body) : {};
    const fallback = source => old[source]?.updated > now - MAX_AGE
      ? { ...old[source], stale: true } : null;
    const report = { next: now + RETRY, posthog: fallback("posthog"), sentry: fallback("sentry") };
    // Persist the cooldown before network I/O, even if the instance is evicted.
    await this.storage.put("snapshot", { schema: 2, next: report.next, body: JSON.stringify(report) });
    const due = [];
    let limited = false;
    await Promise.all([posthog, sentry].map(async load => {
      const source = load === posthog ? "posthog" : "sentry";
      const last = old[source];
      if (last && !last.stale && last.updated + TTL > now) {
        report[source] = last;
        due.push(last.updated + TTL);
        return;
      }
      try {
        report[source] = { updated: now, data: await load(this.env), stale: false };
        due.push(now + TTL);
      } catch (error) {
        const code = error instanceof ReportFailure ? error.message :
          error?.name === "TimeoutError" ? "timeout" : "request_failed";
        (report.errors ??= {})[source] = code;
        limited ||= code === "http_429";
        due.push(now + RETRY);
      }
    }));
    // Respect a provider's rate limit with the full wait.
    report.next = limited ? now + TTL : Math.min(...due);
    const body = JSON.stringify(report);
    await this.storage.put("snapshot", { schema: 2, next: report.next, body });
    return body;
  }
}
