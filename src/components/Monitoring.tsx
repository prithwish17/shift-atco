import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { closeAnalyticsWindow } from "@/lib/analyticsWindow";
import { featureOf, monitorAccount, record } from "@/lib/monitoring";

export function Monitoring() {
  const { user, userRole, loading, roleLoading } = useAuth();
  const { pathname } = useLocation();
  const id = !loading && !roleLoading && userRole ? user?.id : undefined;

  useEffect(() => {
    let active = true;
    void monitorAccount(id).then(() => {
      if (!active || !id) return;
      if (window.matchMedia("(display-mode: standalone)").matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone) record("standalone");
      const feature = featureOf(pathname);
      if (feature) record(feature);
    });
    return () => { active = false; void monitorAccount(); };
  }, [id, pathname]);

  // Signing out or switching accounts ends the Cloudflare report window.
  useEffect(() => closeAnalyticsWindow, [id]);
  return null;
}
