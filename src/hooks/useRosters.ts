import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { format } from "date-fns";
import { getFunctionsProxyBaseUrl } from "@/lib/appConfig";
import { logCriticalEvent } from "@/lib/sentryHelpers";
import { getRosterDateQueryValues, getRosterDateRangeQueryValues, parseRosterDate } from "@/lib/rosterDate";
import { getRosterTeamQueryValues, normalizeRosterTeamKey } from "@/lib/rosterTeam";
import { namesMatch } from "@/lib/nameMatching";
import { applyAlphaRemarks } from "@/lib/alphaRemarks";

export { parseRosterDate } from "@/lib/rosterDate";

export interface RosterEntry {
  id?: string;
  date: string;
  shift: string;
  team: string;
  unit: string;
  employee_name: string;
  position: string;
  /**
   * Row the cell was read from in the sheet's grid block, so the duty grid can
   * reproduce the roster's own unit ordering — which differs from roster to
   * roster.  Null on supervision and special rows, and on anything synced
   * before the scraper started emitting it.
   */
  row_index?: number | null;
  /**
   * Client-side only, never stored: for an ACC Alpha controller on a day
   * roster, the sectors named by the REMARK beside their cell (see
   * src/lib/alphaRemarks.ts).  `unit` stays the cell's own row.
   */
  remark_unit?: string | null;
  /**
   * A1 range the cell occupies in the sheet, merges included ("J13",
   * "K13:K16"), so the duty grid can draw the ACC block exactly as the sheet
   * does.  Null on rows synced before the scraper sent it.
   */
  cell_range?: string | null;
  created_at?: string;
}

const SPECIAL_ROSTER_LABELS = ["EXTRA DUTY", "DUTY CHANGE", "DUTY EXCHANGE"];

function sanitizeFilterValue(value?: string) {
  const normalized = String(value || "").trim();
  if (!normalized || normalized.toLowerCase() === "all") return undefined;
  return normalized;
}

function normalizeRosterTeam(value?: string | null) {
  return normalizeRosterTeamKey(value);
}

function normalizeRosterShift(value?: string | null) {
  return String(value || "").trim().toUpperCase();
}

function matchesRosterDate(value: string | undefined, targetIsoDate?: string) {
  if (!targetIsoDate) return true;
  const parsed = parseRosterDate(value);
  return parsed ? format(parsed, "yyyy-MM-dd") === targetIsoDate : false;
}

function matchesRosterSearch(entry: RosterEntry, search?: string) {
  const normalizedSearch = String(search || "").trim().toLowerCase();
  if (!normalizedSearch) return true;

  return [entry.employee_name, entry.unit, entry.position, entry.team, entry.shift, entry.date]
    .map((value) => String(value || "").toLowerCase())
    .some((value) => value.includes(normalizedSearch));
}

function isSpecialRosterEntry(entry: RosterEntry) {
  const unit = String(entry.unit || "").trim().toUpperCase();
  const position = String(entry.position || "").trim().toUpperCase();
  return SPECIAL_ROSTER_LABELS.some((label) => unit.includes(label) || position.includes(label));
}

// Fetch fresh data from the Google Apps Script via edge function
export function useFetchRoster() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ team, shift, date }: { team: string; shift: string; date?: string }) => {
      const payload = { team, shift, date };

      const { data, error } = await supabase.functions.invoke("fetch-roster", {
        body: payload,
      });

      if (!error) {
        return ((data as { data?: RosterEntry[] } | null)?.data || []) as RosterEntry[];
      }

      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw error;

      const base = import.meta.env.DEV ? getFunctionsProxyBaseUrl() : window.location.origin;

      const res = await fetch(`${base}/api/functions/fetch-roster`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
      });

      const contentType = res.headers.get("content-type") || "";
      if (!res.ok || contentType.includes("text/html")) {
        const errBody = contentType.includes("application/json")
          ? await res.json().catch(() => ({}))
          : {};
        const errorMsg =
          (errBody as { error?: string }).error ||
          error.message ||
          `Failed to fetch roster${contentType.includes("text/html") ? ": received HTML instead of JSON" : ""}`;
        logCriticalEvent('roster_generation_failure', {
          statusCode: res.status,
          contentType,
          team: payload.team,
          shift: payload.shift,
        });
        throw new Error(errorMsg);
      }

      const json = await res.json();
      return (json.data || []) as RosterEntry[];
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["rosters"] });
      queryClient.invalidateQueries({ queryKey: ["my-roster"] });
      queryClient.invalidateQueries({ queryKey: ["shift-roster"] });
      // Lets an already-open duty grid notice the new roster rows and run its
      // automatic sync, instead of waiting for the count query to go stale.
      queryClient.invalidateQueries({ queryKey: ["roster-row-count"] });
    },
  });
}

// Read persisted rosters from Supabase
export function useRosters(filters?: {
  team?: string;
  shift?: string;
  search?: string;
  date?: string;
  excludeSpecialEntries?: boolean;
}) {
  const teamFilter = sanitizeFilterValue(filters?.team);
  const shiftFilter = sanitizeFilterValue(filters?.shift);
  const searchFilter = sanitizeFilterValue(filters?.search);
  const dateFilter = sanitizeFilterValue(filters?.date);
  const dateQueryValues = getRosterDateQueryValues(dateFilter);
  const teamQueryValues = teamFilter ? getRosterTeamQueryValues(teamFilter) : [];
  const excludeSpecialEntries = !!filters?.excludeSpecialEntries;

  return useQuery({
    queryKey: ["rosters", teamFilter, shiftFilter, searchFilter, dateFilter, excludeSpecialEntries],
    queryFn: async () => {
      // Push team and shift filters to the database so the limit(5000) is
      // applied AFTER pre-filtering, not across the whole table.  Without this,
      // when the rosters table exceeds 5000 rows (easy at scale: teams × shifts
      // × dates × employees), the oldest-inserted shift gets silently dropped
      // and appears missing on every date.
      //
      // Fix: When both team and shift filters are applied, a single slice
      // rarely exceeds 5000 rows so a simple .limit(5000) suffices.
      // When either filter is "all" (unset), paginate to avoid truncation
      // that silently drops E team data.
      const hasNarrowFilter = Boolean(teamFilter && shiftFilter);

      if (hasNarrowFilter) {
        // Narrowly filtered — single page is safe
        let query = (supabase.from("rosters" as any) as any)
          .select("*")
          .order("created_at", { ascending: false })
          .in("team", teamQueryValues)
          .ilike("shift", shiftFilter!);

        if (dateQueryValues.length > 0) query = query.in("date", dateQueryValues);

        const { data, error } = await query.limit(5000);

        if (error) throw error;

        return ((data || []) as unknown as RosterEntry[]).filter((entry) => {
          if (teamFilter && normalizeRosterTeam(entry.team) !== normalizeRosterTeam(teamFilter)) return false;
          if (shiftFilter && normalizeRosterShift(entry.shift) !== normalizeRosterShift(shiftFilter)) return false;
          if (!matchesRosterDate(entry.date, dateFilter)) return false;
          if (!matchesRosterSearch(entry, searchFilter)) return false;
          if (excludeSpecialEntries && isSpecialRosterEntry(entry)) return false;
          return true;
        });
      }

      // Broad query (all teams or all shifts) — paginate to avoid truncation
      const PAGE_SIZE = 5000;
      let allRows: RosterEntry[] = [];
      let from = 0;
      let hasMore = true;

      while (hasMore) {
        let query = (supabase.from("rosters" as any) as any)
          .select("*")
          .order("created_at", { ascending: false });

        if (dateQueryValues.length > 0) query = query.in("date", dateQueryValues);
        if (teamFilter) query = query.in("team", teamQueryValues);
        if (shiftFilter) query = query.ilike("shift", shiftFilter);

        const { data, error } = await query.range(from, from + PAGE_SIZE - 1);
        if (error) throw error;

        const rows = (data || []) as unknown as RosterEntry[];
        allRows = allRows.concat(rows);
        hasMore = rows.length === PAGE_SIZE;
        from += PAGE_SIZE;

        if (allRows.length >= 30_000) break;
      }

      return allRows.filter((entry) => {
        if (teamFilter && normalizeRosterTeam(entry.team) !== normalizeRosterTeam(teamFilter)) return false;
        if (shiftFilter && normalizeRosterShift(entry.shift) !== normalizeRosterShift(shiftFilter)) return false;
        if (!matchesRosterDate(entry.date, dateFilter)) return false;
        if (!matchesRosterSearch(entry, searchFilter)) return false;
        if (excludeSpecialEntries && isSpecialRosterEntry(entry)) return false;
        return true;
      });
    },
    staleTime: 60_000,
  });
}

/**
 * True when a roster row's `employee_name` cell names this employee.
 *
 * The sheet almost never writes a bare name.  Most cells carry the designation
 * and ratings — "RANJIT KUMAR/ DGM - RSR+UBN-" — which `namesMatch` strips.
 * Duty-change and extra-duty rows instead spell the assignment out after a
 * colon — "RANJIT KUMAR: UBN-PLR (1330-1530)" — so those match on the name in
 * front of it.  Comparing whole names either side of the separator is what
 * stops "RANJIT KUMAR" claiming "RANJIT KUMAR DAS"'s duties.
 */
export function rosterRowBelongsTo(rowName: string | null | undefined, employeeName: string) {
  if (namesMatch(rowName, employeeName)) return true;
  return namesMatch(String(rowName || "").split(":")[0], employeeName);
}

/**
 * Roster entries for one employee, optionally narrowed to [from, to] (ISO dates).
 *
 * Always pass a range when the caller only cares about a window.  `rosters.date`
 * is a text column, so an unbounded `.order("date").limit(n)` sorts
 * lexicographically — legacy spellings such as "30-Jul-26" sort above every
 * canonical "2026-..." row, and a roster published weeks ahead pushes today off
 * the end of the page entirely.  That is how duties that exist in the table stop
 * reaching the employee's dashboard.
 */
/** The rows a day roster's ACC block is read from: enough to place a remark. */
const ALPHA_CONTEXT_POSITIONS = ["RSR", "ACC PLR", "ACC ALPHA", "REMARK"];
/** Days per context query: a day is ~3 rosters of ~40 ACC rows, under the 1000-row cap. */
const ALPHA_CONTEXT_DATES_PER_QUERY = 5;

/**
 * Gives the employee's own ACC Alpha rows their `remark_unit`.
 *
 * An Alpha controller's sector is written in the REMARK beside their block,
 * not in the row their cell sits on, and reading it needs that roster's ACC
 * rows — which the employee's own rows do not carry.  Only the days the
 * employee is on ACC Alpha are fetched, and only the ACC columns of them.  If
 * the lookup fails the rows are returned as they are, showing the sheet's row.
 */
async function withAlphaRemarkUnits(rows: RosterEntry[]): Promise<RosterEntry[]> {
  const alphaRows = rows.filter(
    (row) =>
      /^ACC[\s-]*(A|ALPHA)$/i.test(String(row.position || "").trim()) &&
      Number.isInteger(row.row_index),
  );
  if (alphaRows.length === 0) return rows;

  const dates = [...new Set(alphaRows.map((row) => row.date))];
  const teams = [...new Set(alphaRows.map((row) => row.team))];
  const shiftsByDate = new Set(alphaRows.map((row) => `${row.date}|${row.shift}|${row.team}`));

  try {
    const context: RosterEntry[] = [];
    for (let i = 0; i < dates.length; i += ALPHA_CONTEXT_DATES_PER_QUERY) {
      const { data, error } = await (supabase.from("rosters" as any) as any)
        .select("id, date, shift, team, unit, employee_name, position, row_index")
        .in("date", dates.slice(i, i + ALPHA_CONTEXT_DATES_PER_QUERY))
        .in("team", teams)
        .in("position", ALPHA_CONTEXT_POSITIONS)
        .limit(1000);
      if (error) throw error;
      ((data || []) as RosterEntry[]).forEach((row) => {
        if (shiftsByDate.has(`${row.date}|${row.shift}|${row.team}`)) context.push(row);
      });
    }

    const remarkUnitById = new Map<string, string>();
    applyAlphaRemarks(context).forEach((row) => {
      if (row.id && row.remark_unit) remarkUnitById.set(row.id, row.remark_unit);
    });
    if (remarkUnitById.size === 0) return rows;

    return rows.map((row) => {
      const remarkUnit = row.id ? remarkUnitById.get(row.id) : undefined;
      return remarkUnit ? { ...row, remark_unit: remarkUnit } : row;
    });
  } catch (error) {
    console.warn("Could not read the ACC A remarks for these duties", error);
    return rows;
  }
}

export function useMyRoster(employeeName?: string, from?: string, to?: string) {
  const normalizedName = String(employeeName || "").trim();

  return useQuery({
    queryKey: ["my-roster", normalizedName, from ?? null, to ?? null],
    enabled: !!normalizedName,
    staleTime: 60_000,
    queryFn: async () => {
      // The scraper stores the sheet cell verbatim, and the sheet appends the
      // designation and ratings to the name: `profiles.full_name` is a prefix of
      // `employee_name`, not equal to it.  Matching the two exactly is why an
      // employee whose duties are sitting in the table sees "No assignment" —
      // only the handful of people whose cell happens to hold a bare name ever
      // matched.  So narrow on the prefix here and settle it with
      // `rosterRowBelongsTo` below, which is how the rest of the app compares
      // roster names to profiles.
      let query = (supabase.from("rosters" as any) as any)
        .select("*")
        .ilike("employee_name", `${normalizedName}%`);

      // Narrow windows are matched spelling-by-spelling so legacy rows still
      // hit; wider ones fall back to a range over the canonical ISO form.
      const dateValues = getRosterDateRangeQueryValues(from, to);
      if (dateValues.length > 0) {
        query = query.in("date", dateValues);
      } else if (from && to) {
        query = query.gte("date", from).lte("date", to);
      }

      const { data, error } = await query.order("date", { ascending: false }).limit(2000);
      if (error) throw error;

      // The prefix deliberately over-fetches — it also pulls in longer names
      // that start the same way ("RANJIT KUMAR" → "RANJIT KUMAR DAS").  Drop
      // those here.
      const mine = ((data || []) as unknown as RosterEntry[]).filter((entry) =>
        rosterRowBelongsTo(entry.employee_name, normalizedName),
      );
      // An ACC Alpha duty is told by the REMARK beside it, not its cell's row.
      return withAlphaRemarkUnits(mine);
    },
  });
}
