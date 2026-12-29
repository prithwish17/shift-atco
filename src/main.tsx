import { createRoot } from "react-dom/client";
import { startVitals } from "./lib/monitoring";
import { initSentry } from "./lib/sentry";
import App from "./App.tsx";
import "./index.css";

startVitals();
createRoot(document.getElementById("root")!).render(<App />);

// Load monitoring after the initial paint so the SDK is not part of the boot bundle.
window.setTimeout(() => {
  void initSentry();
}, 1200);

// ──── Service Worker registration + update lifecycle ────
if ('serviceWorker' in navigator) {
  if (import.meta.env.DEV) {
    // In dev mode, unregister any existing service workers to avoid reload loops.
    // A worker registered by an earlier dev session keeps controlling this page
    // (and intercepting requests via its stale-while-revalidate cache, which
    // conflicts with Vite's HMR module graph) until the page actually navigates —
    // unregister() alone doesn't release it. Force one reload to fully detach.
    navigator.serviceWorker.getRegistrations().then((registrations) => {
      if (registrations.length === 0) return;
      const wasControlled = !!navigator.serviceWorker.controller;
      Promise.all(registrations.map((reg) => reg.unregister())).then(() => {
        if (wasControlled && !sessionStorage.getItem('dev_sw_cleanup_reload')) {
          sessionStorage.setItem('dev_sw_cleanup_reload', '1');
          window.location.reload();
        }
      });
    });
  } else {
    // Browser navigation checks the worker. App builds are checked separately,
    // since a deployment can change the UI without changing the worker.
    void navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(() => { /* The online app also works without a service worker. */ });
  }
}
