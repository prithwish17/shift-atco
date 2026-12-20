import { describe, expect, it } from "vitest";
import { workingHoursPeaks } from "./workingHoursPeaks";

const duty = (duty_date: string, duty_code = "N") => ({ duty_date, duty_code });

describe("working hours fallback peaks", () => {
  it("counts calendar gaps, including leap day, across month boundaries", () => {
    const result = workingHoursPeaks([
      duty("2024-03-01"), duty("2024-02-23"), duty("2024-02-01"),
    ]);
    expect(result.peak7.hours).toBe(12);
    expect(result.peak30.hours).toBe(36);
    expect(workingHoursPeaks([duty("2024-02-01"), duty("2024-03-02")]).peak30.hours).toBe(12);
  });

  it("keeps the last duty per date and breaches only above the limit", () => {
    const rows = [duty("2025-12-31"), duty("2026-01-01"), duty("2026-01-02"),
      duty("2026-01-06"), duty("2026-01-03"), duty("2026-01-03", "NO")];
    expect(workingHoursPeaks(rows).peak7).toEqual({ hours: 48, breached: false });
    expect(workingHoursPeaks([...rows, duty("2026-01-05", "M")]).peak7)
      .toEqual({ hours: 54, breached: true });
  });

  it("finds a later 30-day peak even with a gap after the first duty", () => {
    const rows = Array.from({ length: 16 }, (_, i) => duty(`2026-04-${String(i + 1).padStart(2, "0")}`));
    expect(workingHoursPeaks([duty("2026-01-01"), ...rows]).peak30)
      .toEqual({ hours: 192, breached: true });
    expect(workingHoursPeaks([]).peak30).toEqual({ hours: 0, breached: false });
  });
});
