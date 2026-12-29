import { describe, expect, it } from "vitest";
import { birthDatesFor } from "./birthdays";

describe("birthDatesFor", () => {
  it("lists the same day in each of the last 100 years", () => {
    const dates = birthDatesFor(new Date(2026, 11, 29));
    expect(dates).toHaveLength(101);
    expect(dates).toContain("1990-12-29");
    expect(dates.every((date) => date.endsWith("-12-29"))).toBe(true);
  });

  it("asks only for real dates on 29 February", () => {
    const dates = birthDatesFor(new Date(2028, 1, 29));
    expect(dates).toContain("1992-02-29");
    expect(dates).not.toContain("1990-02-29");
  });

  it("keeps leap-day birthdays on 1 March in a non-leap year only", () => {
    expect(birthDatesFor(new Date(2027, 2, 1))).toContain("1992-02-29");
    expect(birthDatesFor(new Date(2027, 2, 1))).toContain("1990-03-01");
    expect(birthDatesFor(new Date(2027, 1, 28))).not.toContain("1992-02-29");
    expect(birthDatesFor(new Date(2028, 2, 1))).not.toContain("1992-02-29");
  });
});
