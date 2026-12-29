import { describe, expect, it } from "vitest";

import {
  describeVerification,
  isVerificationOpen,
  verificationErrorMessage,
  verificationPollInterval,
  type VerificationAnswer,
  type VerificationState,
  type VerificationSummary,
} from "@/lib/shiftVerification";

const base: VerificationSummary = {
  state: "unknown", eligible: true, prompt: true, compare: true, published: 0, issues: 0, mine: null,
};
const STATES: VerificationState[] = ["unknown", "pending", "published", "verified", "disputed", "outdated", "conflict"];
const ANSWERS: (VerificationAnswer | null)[] = [null, "pending", "published", "match", "different"];
const BOOLS = [true, false];

describe("describeVerification", () => {
  it("shows a question exactly when there are buttons to answer it, in every combination", () => {
    for (const state of STATES) for (const mine of ANSWERS) for (const eligible of BOOLS)
      for (const prompt of BOOLS) for (const compare of BOOLS) for (const published of [0, 1, 3])
        for (const issues of [0, 1]) for (const editing of BOOLS) for (const skipped of BOOLS) {
          const view = describeVerification(
            { state, mine, eligible, prompt, compare, published, issues }, { editing, skipped },
          );
          expect(view.title.endsWith("?")).toBe(view.mode === "ask" || view.mode === "compare");
          expect(view.mode === "read").toBe(!eligible);
        }
  });

  it("tells someone off the shift who can report", () => {
    const view = describeVerification({ ...base, eligible: false, published: 1 });
    expect(view.title).toBe("Not yet confirmed on WhatsApp");
    expect(view.detail).toBe("1 report of publication · Controllers on this shift can report it.");
  });

  it("walks from asking, to comparing, to managing the answer", () => {
    expect(describeVerification(base).mode).toBe("ask");
    const mine = { ...base, mine: "published" as const, published: 1 };
    expect(describeVerification(mine).mode).toBe("compare");
    expect(describeVerification(mine, { skipped: true }).mode).toBe("manage");
    expect(describeVerification(mine, { editing: true }).mode).toBe("ask");
    expect(describeVerification({ ...mine, mine: "match" }).title).toBe("You confirmed a match");
  });

  it("raises the tone for discrepancies", () => {
    expect(describeVerification({ ...base, state: "disputed", issues: 1 }).tone).toBe("warn");
    expect(describeVerification({ ...base, state: "conflict" }).tone).toBe("warn");
    expect(describeVerification({ ...base, state: "outdated", issues: 2 }).tone).toBe("danger");
    expect(describeVerification({ ...base, state: "verified", mine: "match" }).tone).toBe("good");
  });
});

describe("isVerificationOpen", () => {
  const at = (ist: string) => new Date(`${ist}+05:30`);
  it("opens 48 hours ahead and closes when the shift ends, in IST", () => {
    expect(isVerificationOpen("2026-12-29", "M", at("2026-12-26T23:59:00"))).toBe(false);
    expect(isVerificationOpen("2026-12-29", "M", at("2026-12-27T00:00:00"))).toBe(true);
    expect(isVerificationOpen("2026-12-29", "M", at("2026-12-29T12:59:00"))).toBe(true);
    expect(isVerificationOpen("2026-12-29", "M", at("2026-12-29T13:00:00"))).toBe(false);
    expect(isVerificationOpen("2026-12-29", "A", at("2026-12-29T19:00:00"))).toBe(false);
    expect(isVerificationOpen("2026-12-29", "N", at("2026-12-30T06:59:00"))).toBe(true);
    expect(isVerificationOpen("2026-12-29", "N", at("2026-12-30T07:00:00"))).toBe(false);
  });
});

describe("polling and errors", () => {
  it("polls onlookers less than those on shift, and not at all once closed", () => {
    expect(verificationPollInterval(null)).toBe(false);
    expect(verificationPollInterval(base)).toBe(30_000);
    expect(verificationPollInterval({ ...base, eligible: false })).toBe(120_000);
    expect(verificationPollInterval({ ...base, eligible: false, issues: 1 })).toBe(30_000);
    expect(verificationPollInterval({ stale: true })).toBe(60_000);
  });
  it("explains a refusal and falls back to a connection message", () => {
    expect(verificationErrorMessage({ message: "Report not permitted" })).toMatch(/on this shift/);
    expect(verificationErrorMessage(new TypeError("Failed to fetch"))).toMatch(/connection/);
  });
});
