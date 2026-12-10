/**
 * Roster month publication — which future months employees may see.
 *
 * The roster sheet syncs a month ahead, before the roster is final, so a
 * supervisor or admin releases each future month explicitly
 * (`roster_month_publications`, one row per published month).  The current
 * month and every earlier month are always visible.
 *
 * A month is released in two phases: first the 1st to the 15th
 * (`phase = 'first_half'`), then the whole month (`phase = 'full'`).
 *
 * The gate follows the portal, not the viewer's role: every employee-portal
 * page hides unpublished months, including for a supervisor who has switched
 * to it, so it shows exactly what employees see.  Supervisor and WSO pages
 * pass `showAll`, since they build and check the roster.
 *
 * Fails closed: until the publication list has loaded, nothing past the
 * current month is shown.
 */
import { useCallback, useMemo } from "react";
import { format, parseISO, startOfMonth } from "date-fns";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

const PUBLICATIONS_QUERY_KEY = ["roster-month-publications"] as const;

/** Roles allowed to publish (mirrors the table's RLS). */
const ROSTER_PUBLISHER_ROLES = new Set(["admin", "supervisor"]);

export type RosterPublicationPhase = "first_half" | "full";

/** Last day of the month employees see while only the first half is published. */
export const FIRST_HALF_LAST_DAY = 15;

/** How much of a month employees may see. */
export type MonthVisibility = "hidden" | "first_half" | "full";

export interface RosterMonthPublication {
  /** First day of the month, yyyy-MM-dd. */
  month: string;
  phase: RosterPublicationPhase;
  published_by: string | null;
  published_at: string;
}

/** yyyy-MM for a Date or an ISO date string. */
export function monthKey(value: Date | string): string {
  return format(typeof value === "string" ? parseISO(value) : value, "yyyy-MM");
}

export function useRosterPublications() {
  return useQuery({
    queryKey: PUBLICATIONS_QUERY_KEY,
    // Only future months matter; past rows are kept for the record but never read.
    queryFn: async () => {
      const { data, error } = await supabase
        // Not in the generated types yet; the cast is confined to this call.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .from("roster_month_publications" as any)
        // `*` rather than naming `phase`, so this keeps working if the phase
        // migration has not been applied yet; a row without one is a full month.
        .select("*")
        .gte("month", format(startOfMonth(new Date()), "yyyy-MM-dd"))
        .order("month");
      if (error) throw error;
      return ((data || []) as unknown as Array<Partial<RosterMonthPublication>>).map((row) => ({
        month: row.month as string,
        phase: row.phase === "first_half" ? "first_half" : "full",
        published_by: row.published_by ?? null,
        published_at: row.published_at as string,
      })) as RosterMonthPublication[];
    },
    staleTime: 5 * 60_000,
  });
}

export function useRosterVisibility({ showAll = false }: { showAll?: boolean } = {}) {
  const { userRole } = useAuth();
  const { data: publications, isLoading } = useRosterPublications();

  const canPublish = !!userRole && ROSTER_PUBLISHER_ROLES.has(userRole);

  /** yyyy-MM → published phase. */
  const publishedMonths = useMemo(
    () => new Map((publications || []).map((p) => [p.month.slice(0, 7), p.phase] as const)),
    [publications],
  );

  /** How much of the month holding this date (yyyy-MM-dd or Date) may be shown. */
  const monthVisibility = useCallback(
    (value: Date | string): MonthVisibility => {
      if (showAll) return "full";
      const month = typeof value === "string" ? value.slice(0, 7) : monthKey(value);
      const current = monthKey(new Date());
      if (month < current) return "full";
      // The current month is visible in full unless it has been narrowed to 1–15.
      if (month === current) return publishedMonths.get(month) ?? "full";
      return publishedMonths.get(month) ?? "hidden";
    },
    [showAll, publishedMonths],
  );

  /** Whether this exact day (yyyy-MM-dd or Date) may be shown. */
  const isDateVisible = useCallback(
    (value: Date | string) => {
      const visibility = monthVisibility(value);
      if (visibility !== "first_half") return visibility === "full";
      const day = typeof value === "string" ? Number(value.slice(8, 10)) : value.getDate();
      return day <= FIRST_HALF_LAST_DAY;
    },
    [monthVisibility],
  );

  return { canPublish, isDateVisible, monthVisibility, publishedMonths, isLoading };
}

/**
 * Publish a month (any date inside it) up to a phase: the 1st–15th, or the
 * whole month.  Also moves an already-published month between the phases.
 */
export function usePublishRosterMonth() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ month, phase }: { month: Date; phase: RosterPublicationPhase }) => {
      const { data: auth } = await supabase.auth.getUser();
      const { error } = await supabase
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .from("roster_month_publications" as any)
        .upsert(
          {
            month: format(startOfMonth(month), "yyyy-MM-dd"),
            phase,
            published_by: auth.user?.id,
            published_at: new Date().toISOString(),
          },
          { onConflict: "month" },
        );
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: PUBLICATIONS_QUERY_KEY }),
  });
}

/** Withdraw a published month entirely (both phases). */
export function useUnpublishRosterMonth() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (month: Date) => {
      const { error } = await supabase
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .from("roster_month_publications" as any)
        .delete()
        .eq("month", format(startOfMonth(month), "yyyy-MM-dd"));
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: PUBLICATIONS_QUERY_KEY }),
  });
}
