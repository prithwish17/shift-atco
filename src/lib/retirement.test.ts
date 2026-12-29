import { describe, expect, it } from "vitest";
import { getMasterDos, getRetirement } from "./retirement";

const now = new Date(2026, 11, 29, 15, 30);

describe("getRetirement", () => {
  it("formats the date and the time left", () => {
    expect(getRetirement("2030-08-31", now)).toEqual({ date: "31 Aug 2030", remaining: "3 yr 8 mo left" });
    expect(getRetirement("2028-12-29", now)?.remaining).toBe("2 yr left");
    expect(getRetirement("2027-03-31", now)?.remaining).toBe("3 mo left");
    expect(getRetirement("2026-12-31", now)?.remaining).toBe("2 days left");
    expect(getRetirement("2026-12-30", now)?.remaining).toBe("1 day left");
  });

  it("handles the day itself and past dates", () => {
    expect(getRetirement("2026-12-29", now)?.remaining).toBe("Today");
    expect(getRetirement("2026-11-30", now)?.remaining).toBe("Retired");
  });

  it("returns null without a usable date", () => {
    for (const value of [undefined, null, "", "not a date", 5]) expect(getRetirement(value, now)).toBeNull();
    expect(getMasterDos(null)).toBeUndefined();
    expect(getMasterDos({ master_dos: "2030-08-31" })).toBe("2030-08-31");
  });
});
