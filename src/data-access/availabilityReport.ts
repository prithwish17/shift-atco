import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { endOfMonth, format, parseISO } from "date-fns";
import { fetchSupervisorScheduleMembers } from "@/hooks/useSupervisorScheduleMembers";
import { supabase } from "@/integrations/supabase/client";
import {
  buildMonthlyAvailabilityReport,
  getSufficiencyColor,
  type AvailabilityReportRow,
  type AvailabilityShiftCode,
  type AvailabilityShiftReportSection,
} from "@/lib/supervisorAvailability";

type Shift = Omit<AvailabilityShiftReportSection, "shiftCode">;
interface DailyRow {
  iso_date: string;
  date_label: string;
  day_label: string;
  avail_m: number;
  avail_a: number;
  avail_n: number;
  net_m: number;
  net_a: number;
  net_n: number;
  shift_m: Shift;
  shift_a: Shift;
  shift_n: Shift;
}

// The report migration is newer than the generated Supabase types.
const reportClient = supabase as unknown as {
  rpc(name: "get_daily_availability", args: { p_month: string }): PromiseLike<{
    data: DailyRow[] | null;
    error: unknown;
  }>;
};

function section(shift: Shift, shiftCode: AvailabilityShiftCode): AvailabilityShiftReportSection {
  return {
    ...shift,
    shiftCode,
    teamCode: shift.teamCode || shiftCode,
    groups: shift.groups.map(group => ({
      ...group,
      colorClass: getSufficiencyColor(group.available, group.required),
    })),
  };
}

function toReportRow(row: DailyRow): AvailabilityReportRow {
  return {
    isoDate: row.iso_date,
    dateLabel: row.date_label,
    dayLabel: row.day_label,
    availability: { M: row.avail_m, A: row.avail_a, N: row.avail_n },
    net: { M: row.net_m, A: row.net_a, N: row.net_n },
    shifts: {
      M: section(row.shift_m, "M"),
      A: section(row.shift_a, "A"),
      N: section(row.shift_n, "N"),
    },
  };
}

export function availabilityReportQuery(client: QueryClient, month: string) {
  return queryOptions({
    queryKey: ["daily-availability-report", month],
    staleTime: 2 * 60_000,
    queryFn: async (): Promise<AvailabilityReportRow[]> => {
      try {
        const { data: rows, error } = await reportClient.rpc("get_daily_availability", { p_month: month });
        if (!error && rows?.length) return rows.map(toReportRow);
      } catch {
        // Deployments without the summary RPC use the schedule calculation below.
      }

      // Share fresh or in-flight schedule reads with the Daily Availability Chart.
      const start = month + "-01";
      const date = parseISO(start);
      const end = format(endOfMonth(date), "yyyy-MM-dd");
      const members = await client.fetchQuery({
        queryKey: ["supervisor-schedule-members", start, end],
        queryFn: () => fetchSupervisorScheduleMembers(start, end, true),
        staleTime: 60_000,
        retry: false,
      });
      return buildMonthlyAvailabilityReport(date, members).rows;
    },
  });
}
