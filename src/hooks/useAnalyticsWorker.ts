import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { AccessRequired, analyticsOrigin, fetchSnapshot, readSnapshot, refreshDelay } from "@/lib/analyticsWorker";
import { adoptAnalyticsWindow, analyticsWindow, openAnalyticsWindow } from "@/lib/analyticsWindow";

const origin = import.meta.env.VITE_ANALYTICS_WORKER_URL;

export function useAnalyticsWorker() {
  const { userRole, user } = useAuth();
  const client = useQueryClient();
  const userId = user?.id;
  const [notice, setNotice] = useState("");
  const enabled = Boolean(origin && userId && userRole === "admin");
  const query = useQuery({
    queryKey: ["cloudflare-report", userId],
    enabled,
    queryFn: ({ signal }) => fetchSnapshot(origin, signal, analyticsWindow()),
    retry: false,
    staleTime: 30 * 60 * 1000,
    gcTime: 0,
    refetchInterval: q => q.state.error instanceof AccessRequired ? false : refreshDelay(q.state.data?.next),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
  });
  const { refetch } = query;
  useEffect(() => {
    if (!enabled) return;
    async function ready(event: MessageEvent) {
      const popup = analyticsWindow();
      if (!event.source || (popup && event.source !== popup) || event.origin !== analyticsOrigin(origin) ||
          event.data?.type !== "atcora:ready") return;
      adoptAnalyticsWindow(event.source as Window);
      setNotice("");
      // The first report arrives with the sign-in, because phones suspend the
      // Cloudflare window as soon as the admin returns to this one.
      if (event.data.report) {
        const queryKey = ["cloudflare-report", userId];
        await client.cancelQueries({ queryKey });
        client.setQueryData(queryKey, readSnapshot(event.data.report));
      } else void refetch();
    }
    window.addEventListener("message", ready);
    return () => { window.removeEventListener("message", ready); };
  }, [enabled, userId, refetch, client]);

  function connect() {
    if (!enabled) return;
    setNotice(openAnalyticsWindow(analyticsOrigin(origin) + "/connect")
      ? "Complete sign-in in the Cloudflare window. Keep it open for updates."
      : "Allow pop-ups for ATCORA, then try again.");
  }
  const needsAccess = query.error instanceof AccessRequired;
  // Losing contact keeps the last report on screen. An explicit refusal clears it.
  const denied = query.error instanceof AccessRequired && query.error.denied;
  return { ...query, data: enabled && !denied ? query.data : undefined,
    configured: Boolean(origin), needsAccess, connect,
    notice: notice || (needsAccess && query.error instanceof AccessRequired && query.error.reason) || "" };
}
