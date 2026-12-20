import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchScheduleRowsInRange } from "@/data-access/schedule-reads";
import { fetchSupervisorScheduleMembers } from "../useSupervisorScheduleMembers";

vi.mock("@/data-access/schedule-reads", () => ({ fetchScheduleRowsInRange: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({ data: [], neq: () => ({ data: [] }) }),
    }),
  },
}));

describe("availability roster reads", () => {
  const read = vi.mocked(fetchScheduleRowsInRange);
  beforeEach(() => { read.mockReset().mockResolvedValue([]); });

  it("covers the 65-day search across a year boundary without overlap", async () => {
    await fetchSupervisorScheduleMembers("2026-12-01", "2027-02-03", true);
    expect(read.mock.calls.map(([range]) => range)).toEqual([
      { startDate: "2026-12-01", endDate: "2026-12-22" },
      { startDate: "2026-12-23", endDate: "2027-01-13" },
      { startDate: "2027-01-14", endDate: "2027-02-03" },
    ]);
  });

  it("rejects an incomplete scan if one parallel read fails", async () => {
    read.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("offline"));
    await expect(fetchSupervisorScheduleMembers("2026-12-01", "2026-12-15", true)).rejects.toThrow("offline");
  });

  it("keeps one read for other pages", async () => {
    await fetchSupervisorScheduleMembers("2026-12-01", "2026-12-31");
    expect(read).toHaveBeenCalledTimes(1);
  });
});
