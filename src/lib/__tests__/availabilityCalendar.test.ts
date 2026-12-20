import { expect, it, vi } from "vitest";
import { buildRosterMatrix, SHIFT_ORDER } from "../rosterMatrix";

vi.mock("@/hooks/useRosters", async () => import("../rosterDate"));

it.each([new Date(2024, 1, 1), new Date(2026, 11, 1)])(
  "keeps every shift and team label without downloading roster rows for %s",
  (month) => {
    const calendar = buildRosterMatrix([], month);
    const entries = calendar.dates.flatMap(({ isoDate }) =>
      SHIFT_ORDER.map(shift => ({
        date: isoDate, shift, team: "fallback", unit: "ADC", employee_name: "Example", position: "",
      })),
    );
    const populated = buildRosterMatrix(entries, month);

    expect(populated.rows).toHaveLength(1);
    expect(calendar.dates).toHaveLength(new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate());
    expect(calendar.dates).toEqual(populated.dates);
    expect(calendar.monthLabel).toEqual(populated.monthLabel);
  },
);
