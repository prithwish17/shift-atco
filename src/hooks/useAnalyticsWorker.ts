import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { AccessRequired, analyticsOrigin, fetchSnapshot } from "@/lib/analyticsWorker";

const origin = import.meta.env.VITE_ANALYTICS_WORKER_URL;
const interval = 30 * 60 * 1000;

export function useAnalyticsWorker() {
  const { userRole, user } = useAuth();
  const popup = useRef<Window | null>(null);
  const [notice, setNotice] = useState("");
  const enabled = Boolean(origin && user && userRole === "admin");
  const query = useQuery({
    queryKey: ["cloudflare-report", user?.id],
    enabled,
    queryFn: ({ signal }) => fetchSnapshot(origin, signal, popup.current),
    retry: false,
    staleTime: interval,
    gcTime: 0,
    refetchInterval: q => q.state.error instanceof AccessRequired ? false : interval,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
  });
  const { refetch } = query;
  useEffect(() => {
    if (!enabled) return;
    function ready(event: MessageEvent) {
      if (!popup.current || event.source !== popup.current || event.origin !== analyticsOrigin(origin) ||
          event.data?.type !== "atcora:ready") return;
      setNotice("");
      void refetch();
    }
    window.addEventListener("message", ready);
    return () => {
      window.removeEventListener("message", ready);
      popup.current?.close();
      popup.current = null;
    };
  }, [enabled, user?.id, refetch]);

  function connect() {
    if (!enabled) return;
    popup.current?.close();
    popup.current = window.open(analyticsOrigin(origin) + "/connect", "_blank", "popup,width=540,height=720");
    setNotice(popup.current ? "Complete sign-in in the Cloudflare window. Keep it open for updates."
      : "Allow pop-ups for ATCORA, then try again.");
  }
  const needsAccess = query.error instanceof AccessRequired;
  return { ...query, data: enabled && !needsAccess ? query.data : undefined,
    configured: Boolean(origin), needsAccess, notice, connect };
}
