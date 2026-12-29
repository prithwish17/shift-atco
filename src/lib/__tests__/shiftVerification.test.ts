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
  it("asks only people on the shift, and only when unanswered or opened by them", () => {
    for (const state of STATES) for (const mine of ANSWERS) for (const eligible of BOOLS)
      for (const prompt of BOOLS) for (const compare of BOOLS) for (const published of [0, 1, 3])
        for (const issues of [0, 1]) for (const open of [null, "ask", "compare"] as const) {
          const view = describeVerification({ state, mine, eligible, prompt, compare, published, issues }, open);
          const card = view.mode === "ask" || view.mode === "compare";
          expect(view.title.endsWith("?")).toBe(card);
          expect(view.mode === "read").toBe(!eligible);
          if (mine && !open) expect(card).toBe(false);
        }
  });

  it("tells everyone else how many people reported it", () => {
    const line = (over: Partial<VerificationSummary>) =>
      describeVerification({ ...base, eligible: false, ...over }).title;
    expect(line({})).toBe("No one has confirmed it’s on WhatsApp yet");
    expect(line({ published: 1 })).toBe("1 person said it’s published on WhatsApp");
    expect(line({ published: 3, state: "published" })).toBe("3 people said it’s published on WhatsApp");
    expect(line({ published: 3, state: "disputed", issues: 1 })).toBe("1 discrepancy reported · Check WhatsApp");
  });

  it("counts the viewer's own report as theirs", () => {
    const line = (over: Partial<VerificationSummary>) => describeVerification({ ...base, ...over }).title;
    expect(line({ mine: "published", published: 1 })).toBe("You said it’s published on WhatsApp");
    expect(line({ mine: "published", published: 3 })).toBe("You and 2 others said it’s published on WhatsApp");
    expect(line({ mine: "pending", published: 1 })).toBe("You said it’s not published yet · 1 person said it is");
    expect(line({ mine: "match", published: 2 })).toBe("You confirmed it matches WhatsApp · 1 other report");
  });

  it("offers the comparison only after reporting publication", () => {
    expect(describeVerification({ ...base, mine: "published", published: 1 }, "compare").mode).toBe("compare");
    expect(describeVerification({ ...base, mine: "match", published: 1 }, "compare").mode).toBe("answered");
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
