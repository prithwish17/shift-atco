import { QueryClient } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { availabilityReportQuery } from "../availabilityReport";
import { buildMonthlyAvailabilityReport, getSufficiencyColor } from "@/lib/supervisorAvailability";

const { rpc, fetchMembers } = vi.hoisted(() => ({ rpc: vi.fn(), fetchMembers: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/hooks/useSupervisorScheduleMembers", () => ({ fetchSupervisorScheduleMembers: fetchMembers }));

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  rpc.mockReset().mockResolvedValue({ error: new Error("RPC unavailable") });
  fetchMembers.mockReset().mockResolvedValue([]);
});

it("shares the prefetched server report and keeps the server totals, net and group colors", async () => {
  const shift = {
    teamCode: "B", totalAvailable: 49, totalRequired: 50, net: -1,
    groups: [{ group: 1, label: "RSR", available: 11, required: 12, net: -1 }],
  };
  rpc.mockResolvedValue({ data: [{
    iso_date: "2026-12-01", date_label: "01-Dec-2026", day_label: "TUE",
    avail_m: 49, avail_a: 50, avail_n: 56, net_m: -1, net_a: 0, net_n: 1,
    shift_m: shift, shift_a: shift, shift_n: shift,
  }] });
  await client.prefetchQuery(availabilityReportQuery(client, "2026-12"));
  const [row] = await client.fetchQuery(availabilityReportQuery(client, "2026-12"));
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith("get_daily_availability", { p_month: "2026-12" });
  expect(fetchMembers).not.toHaveBeenCalled();
  expect(row.availability).toEqual({ M: 49, A: 50, N: 56 });
  expect(row.net).toEqual({ M: -1, A: 0, N: 1 });
  expect(row.shifts.M.groups[0].colorClass).toBe(getSufficiencyColor(11, 12));
});

it("reuses the chart's fresh schedules when the RPC is unavailable", async () => {
  const members = [{ employee_id: "1", duty_date: "2024-02-14", duty_code: "A+M", highest_rating: "RSR" }];
  client.setQueryData(["supervisor-schedule-members", "2024-02-01", "2024-02-29"], members);
  const rows = await client.fetchQuery(availabilityReportQuery(client, "2024-02"));
  expect(fetchMembers).not.toHaveBeenCalled();
  expect(rows).toHaveLength(29);
  expect(rows[13].availability).toEqual({ M: 1, A: 1, N: 0 });
});

it("reads the entire month in parallel on a cache miss", async () => {
  rpc.mockRejectedValue(new Error("offline"));
  const rows = await client.fetchQuery(availabilityReportQuery(client, "2026-12"));
  expect(fetchMembers).toHaveBeenCalledTimes(1);
  expect(fetchMembers).toHaveBeenCalledWith("2026-12-01", "2026-12-31", true);
  expect(rows).toEqual(buildMonthlyAvailabilityReport(new Date(2026, 11, 1), []).rows);
});

it("propagates failed schedule reads instead of displaying false zeroes", async () => {
  fetchMembers.mockRejectedValue(new Error("incomplete"));
  await expect(client.fetchQuery(availabilityReportQuery(client, "2026-12"))).rejects.toThrow("incomplete");
});
