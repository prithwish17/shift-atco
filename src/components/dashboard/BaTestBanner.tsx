import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FlaskConical, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useUserProfile } from "@/hooks/useUsers";
import { useDashboardDate } from "@/hooks/useDashboardDate";
import { supabase } from "@/integrations/supabase/client";

export function BaTestBanner() {
  const { user } = useAuth();
  const { profile } = useUserProfile(user?.id);
  const today = useDashboardDate();
  const dismissalKey = `ba-test-banner-dismissed:${user?.id}`;
  const [dismissedDate, setDismissedDate] = useState(() => localStorage.getItem(dismissalKey));

  const { data: baTestRows = [] } = useQuery({
    queryKey: ["ba-test-list-dashboard", today],
    queryFn: async () => {
      const { data } = await supabase
        .from("ba_test_list")
        .select("employee_code, employee_name, shift, list_type")
        .eq("test_date", today);
      return data ?? [];
    },
    // The banner's cutoffs move on a 30-minute grid, so minute-by-minute polling
    // only cost every employee a request a minute.
    staleTime: 5 * 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
    enabled: !!profile,
  });

  /** This employee's row on today's BA list, regardless of the banner cutoff. */
  const myBaTestEntry = useMemo(() => {
    if (!profile || baTestRows.length === 0) return null;

    const myCode = String(profile.employee_id ?? "").trim().toLowerCase();
    const myName = String(profile.full_name ?? "").trim().toLowerCase();
    const mine = baTestRows.filter(r =>
      (myCode && String(r.employee_code ?? "").trim().toLowerCase() === myCode) ||
      (myName && String(r.employee_name ?? "").trim().toLowerCase() === myName)
    );
    if (mine.length === 0) return null;

    // A main-list selection outranks a standby one: the compulsory test is the
    // thing the employee has to act on.
    return mine.find(r => String(r.list_type ?? "MAIN").toUpperCase() !== "STANDBY") ?? mine[0];
  }, [baTestRows, profile]);

  const baTestAlert = useMemo(() => {
    const match = myBaTestEntry;
    if (!match) return null;

    // Time-aware visibility: hide banner after shift cutoff (IST)
    const now = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000;
    const istNow = new Date(now.getTime() + istOffset);
    const istHour = istNow.getUTCHours();
    const istMin = istNow.getUTCMinutes();
    const istTimeMinutes = istHour * 60 + istMin;

    const shift = (match.shift ?? "").toUpperCase();
    let cutoffMinutes: number;
    if (shift.includes("MORNING")) cutoffMinutes = 7 * 60 + 30; // 07:30
    else if (shift.includes("AFTERNOON")) cutoffMinutes = 13 * 60 + 30; // 13:30
    else if (shift.includes("NIGHT")) cutoffMinutes = 19 * 60 + 30; // 19:30
    else if (shift.includes("GENERAL")) cutoffMinutes = 10 * 60 + 45; // 10:45
    else return match; // Unknown shift - always show

    // Hide banner after cutoff
    if (istTimeMinutes >= cutoffMinutes) return null;
    return match;
  }, [myBaTestEntry]);

  if (!baTestAlert || dismissedDate === today) return null;

  function handleDismissBaBanner() {
    localStorage.setItem(dismissalKey, today);
    setDismissedDate(today);
  }

  const isStandby = String(baTestAlert.list_type ?? "MAIN").toUpperCase() === "STANDBY";
  const shiftLabel = baTestAlert.shift ? `${baTestAlert.shift} Shift` : "Today";
  const tone = isStandby
    ? {
        wrap:    "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20",
        bubble:  "bg-amber-100 dark:bg-amber-800/50",
        icon:    "text-amber-600 dark:text-amber-400",
        title:   "text-amber-800 dark:text-amber-200",
        body:    "text-amber-700 dark:text-amber-300",
        dismiss: "hover:bg-amber-200 dark:hover:bg-amber-800/50",
      }
    : {
        wrap:    "border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-900/20",
        bubble:  "bg-red-100 dark:bg-red-800/50",
        icon:    "text-red-600 dark:text-red-400",
        title:   "text-red-800 dark:text-red-200",
        body:    "text-red-700 dark:text-red-300",
        dismiss: "hover:bg-red-200 dark:hover:bg-red-800/50",
      };

  return (
    <div className={`rounded-xl border p-4 md:p-5 relative ${tone.wrap}`}>
      <div className="flex items-start gap-3">
        <div className={`size-9 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${tone.bubble}`}>
          <FlaskConical className={`size-4 ${tone.icon}`} />
        </div>
        <div className="flex-1 min-w-0 pr-8">
          <p className={`text-sm font-semibold ${tone.title}`}>
            {isStandby ? "BA Test Standby" : "Mandatory BA Test"} — {shiftLabel}
          </p>
          <p className={`mt-1 text-sm leading-snug ${tone.body}`}>
            {isStandby
              ? "You’re on standby for today’s BA test. Please remain available."
              : "You’re selected for today’s BA test. Report before your shift."}
          </p>
        </div>
        <button
          onClick={handleDismissBaBanner}
          className={`absolute top-3 right-3 size-6 flex items-center justify-center rounded-md transition-colors ${tone.dismiss}`}
          aria-label="Dismiss BA test alert"
        >
          <X className={`size-4 ${tone.icon}`} />
        </button>
      </div>
    </div>
  );
}
