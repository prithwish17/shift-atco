import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { safeStorage } from "./safeStorage";
import { serverNow } from "./serverClock";

const MINUTE = 60_000;
const CHECK_INTERVAL = 15 * MINUTE;
const SHARED_CHECK = "atcora:build-check";
const RELOAD_GUARD = "atcora:last-refresh";
const SAFE_PAGES = new Set([
  "/employee", "/employee/roster", "/employee/schedule", "/roster",
  "/wso", "/wso/roster", "/supervisor", "/supervisor/roster", "/admin",
]);

// 04:00 IST = 22:30 UTC the previous day. Each open document must cross
// the boundary itself. A fresh navigation already fetched the app shell.
export function refreshDay(ms: number) {
  return Math.floor((ms + 90 * MINUTE) / (24 * 60 * MINUTE));
}

interface Probe { at: number; buildId: string }

function readProbe(): Probe | undefined {
  try {
    const value = JSON.parse(safeStorage.getItem(SHARED_CHECK) ?? "null");
    if (typeof value?.at === "number" && typeof value.buildId === "string") return value;
  } catch { /* Invalid or unavailable storage: check this tab independently. */ }
}

// No API requests, query invalidations or database reads. A small static file
// also confirms the network is usable before we leave a working offline page.
export function startAppRefresh(client: QueryClient, buildId: string) {
  const started = Date.now();
  const spread = Math.random() * 5 * MINUTE;
  let lastInput = started;
  let lastAttempt = 0;
  let running = false;
  let reloading = false;
  let offered = false;
  let probe: Probe | undefined;

  const visible = () => !document.hidden && navigator.onLine;
  const busy = () => client.isMutating() > 0 || !!document.querySelector(
    '[role="dialog"], [role="alertdialog"], [aria-busy="true"], input:focus, textarea:focus, [contenteditable="true"]:focus',
  );

  function reload() {
    if (reloading || !visible() || busy()) return;
    try {
      const last = Number(sessionStorage.getItem(RELOAD_GUARD));
      if (Date.now() - last < 5 * MINUTE && Date.now() >= last) return;
      sessionStorage.setItem(RELOAD_GUARD, String(Date.now()));
    } catch {
      // Without a loop guard never auto-reload a mismatched deployment.
      return;
    }
    reloading = true;
    location.reload();
  }

  async function check() {
    if (running || reloading || !visible()) return;
    const now = Date.now();
    // Apply the same server clock correction to both ends of this session.
    const time = serverNow().getTime();
    const daily = refreshDay(time - spread) > refreshDay(time - (now - started));
    const shared = readProbe();
    // Another tab may have recorded the previous deployment before this tab
    // loaded a newer bundle. Never reload a new tab based on that old result.
    if (shared && shared.at <= now && (shared.at >= started || shared.buildId === buildId)
        && (!probe || shared.at > probe.at)) probe = shared;
    const age = probe ? now - probe.at : Infinity;
    const needsProbe = !probe || age < 0 || age >= CHECK_INTERVAL ||
      (daily && refreshDay(time - age) !== refreshDay(time));
    if (needsProbe) {
      if (now - lastAttempt < MINUTE) return;
      lastAttempt = now;
      running = true;
      const abort = new AbortController();
      const timer = window.setTimeout(() => abort.abort(), 10_000);
      try {
        const res = await fetch("/version.json", { cache: "no-store", signal: abort.signal });
        if (!res.ok) return;
        const version = await res.json();
        if (typeof version?.buildId !== "string" || !version.buildId) return;
        probe = { at: Date.now(), buildId: version.buildId };
        try { safeStorage.setItem(SHARED_CHECK, JSON.stringify(probe)); } catch { /* quota */ }
      } catch {
        return; // Offline, captive portal, or incomplete deployment. Retry later.
      } finally {
        clearTimeout(timer);
        running = false;
      }
    }
    if (!probe || (!daily && probe.buildId === buildId) || !visible() || busy()) return;
    if (SAFE_PAGES.has(location.pathname) && !document.querySelector("form, textarea, [contenteditable=true]")) {
      if (Date.now() - lastInput >= 45_000) reload();
    } else if (!offered) {
      offered = true;
      toast("Refresh available", {
        description: "Save your work before refreshing.",
        duration: Infinity,
        action: { label: "Refresh", onClick: reload },
      });
    }
  }

  function activity() { lastInput = Date.now(); }
  for (const event of ["keydown", "pointerdown", "input", "scroll"]) {
    document.addEventListener(event, activity, { passive: true, capture: true });
  }
  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", check);
  window.addEventListener("online", check);
  // The minute tick is local. Only a visible tab with an expired probe fetches.
  window.setInterval(check, MINUTE);
  void check();
}
