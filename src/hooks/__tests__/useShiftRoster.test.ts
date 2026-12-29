import { describe, expect, it, vi } from "vitest";

import { useShiftRoster, type ShiftRosterResult } from "@/hooks/useShiftRoster";

const { stored } = vi.hoisted(() => {
  const row = (unit: string, position: string, employee_name: string) => ({
    date: "2026-03-09", shift: "Morning", team: "C", unit, position, employee_name, row_index: 10,
  });
  return { stored: [row("UKW", "ACC ALPHA", "Test One"), row("UKW+UKN", "REMARK", "UBN ALPHA")] };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ select: () => ({ in: () => ({ limit: async () => ({ data: stored, error: null }) }) }) }),
  },
}));

// Only the query function is under test, so it is handed back without React.
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: unknown) => options,
  useQueryClient: () => ({}),
}));

describe("useShiftRoster", () => {
  // Shift verification compares `sourceRows` with the database row for row.
  it("keeps the stored unit of a merged REMARK while the display row is relabelled", async () => {
    const { queryFn } = useShiftRoster("2026-03-09") as unknown as {
      queryFn: () => Promise<ShiftRosterResult>;
    };
    const day = await queryFn();

    const remarkUnit = (rows: ShiftRosterResult["rows"]) =>
      rows.find((row) => row.position === "REMARK")?.unit;
    expect(remarkUnit(day.rows)).toBe("UKW");
    expect(remarkUnit(day.sourceRows)).toBe("UKW+UKN");
  });
});
