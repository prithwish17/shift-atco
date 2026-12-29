import { describe, expect, it } from "vitest";
import { getRetirement } from "./retirement";

const now = new Date(2026, 11, 29, 15, 30);

describe("getRetirement", () => {
  it("is the last day of the month of the 60th birthday", () => {
    expect(getRetirement("1998-03-05", now)).toEqual({ date: "31 Mar 2058", remaining: "31 yr 3 mo left" });
    expect(getRetirement("1966-03-31", now)?.date).toBe("31 Mar 2026");
    expect(getRetirement("1968-02-29", now)?.date).toBe("29 Feb 2028");
    expect(getRetirement("1970-12-10", now)?.date).toBe("31 Dec 2030");
  });

  it("is a month earlier for someone born on the 1st", () => {
    expect(getRetirement("1966-12-01", now)?.date).toBe("30 Nov 2026");
    expect(getRetirement("1970-01-01", now)?.date).toBe("31 Dec 2029");
  });

  it("describes the time left", () => {
    expect(getRetirement("1966-12-19", now)?.remaining).toBe("2 days left");
    expect(getRetirement("1967-03-10", now)?.remaining).toBe("3 mo left");
    expect(getRetirement("1966-12-19", new Date(2026, 11, 31, 9))?.remaining).toBe("Today");
    expect(getRetirement("1966-11-15", now)?.remaining).toBe("Retired");
  });

  it("returns null without a usable date of birth", () => {
    for (const value of [undefined, null, "", "not a date"]) expect(getRetirement(value, now)).toBeNull();
  });
});
