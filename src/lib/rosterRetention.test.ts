import { expect, it } from "vitest";
import { rosterCutoff } from "./rosterRetention";

it("moves the 14-day boundary at midnight in India", () => {
  expect(rosterCutoff(Date.parse("2026-12-20T18:29:59Z"))).toBe("2026-12-06");
  expect(rosterCutoff(Date.parse("2026-12-20T18:30:00Z"))).toBe("2026-12-07");
});

it("handles year boundaries and leap days", () => {
  expect(rosterCutoff(Date.parse("2027-01-01T00:00:00Z"))).toBe("2026-12-18");
  expect(rosterCutoff(Date.parse("2028-03-14T00:00:00Z"))).toBe("2028-02-29");
});
