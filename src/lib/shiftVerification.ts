import type { ShiftCode } from "@/lib/shiftRoster";

/**
 * shiftVerification.ts — what the "published on WhatsApp?" bar says and offers.
 *
 * The rules live here, away from React, so every combination can be tested.
 * The one that matters most: a question is only ever put to someone who can
 * answer it.  Reporting is limited to the controllers on duty for the shift
 * (decided by the `shift_verification` RPC); everyone else reads a statement.
 */

export type VerificationAnswer = "pending" | "published" | "match" | "different";
export type VerificationState =
  | "unknown"
  | "pending"
  | "published"
  | "verified"
  | "disputed"
  | "outdated"
  | "conflict";

/** What the RPC returns when the caller's rows match the stored roster. */
export interface VerificationSummary {
  state: VerificationState;
  /** The viewer is on duty for this shift, so may report. */
  eligible: boolean;
  /** Close enough to the shift to ask for a report. */
  prompt: boolean;
  /** There are assignments to compare with WhatsApp. */
  compare: boolean;
  published: number;
  issues: number;
  mine: VerificationAnswer | null;
}

/** `stale`: the stored roster is not the one on screen.  `null`: reporting is closed. */
export type VerificationResult = VerificationSummary | { stale: true } | null;

export const isStale = (result: VerificationResult | undefined): result is { stale: true } =>
  !!result && "stale" in result;

/**
 * How the bar is drawn.  `ask` and `compare` are questions and get a card with
 * buttons; `answered` and `read` are one small line.  Only somebody on the shift
 * who has not answered is prompted; `compare` opens only when they choose it.
 */
export type VerificationMode = "ask" | "compare" | "answered" | "read";
export type VerificationTone = "neutral" | "good" | "warn" | "danger";
/** The question the viewer has opened from the small line. */
export type OpenQuestion = "ask" | "compare" | null;

export interface VerificationView {
  mode: VerificationMode;
  tone: VerificationTone;
  title: string;
  /** Second line of a card; empty for the small line. */
  detail: string;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** After reporting that it is published, there is something to compare it with. */
export const canCompare = (summary: VerificationSummary) =>
  summary.eligible && summary.compare && summary.mine === "published";

/** The small line: warnings first, then who said what. */
function summaryLine({ state, published, issues, mine }: VerificationSummary): string {
  if (state === "outdated") {
    return `May be outdated · ${count(issues, "discrepancy", "discrepancies")} reported · Check WhatsApp`;
  }
  if (issues > 0) {
    if (mine === "different" && issues === 1) return "You reported a discrepancy · Check WhatsApp";
    return `${count(issues, "discrepancy", "discrepancies")} reported · Check WhatsApp`;
  }
  if (state === "conflict") return "Reports conflict on whether it’s published · Check WhatsApp";

  // The viewer's own report is in the total, unless they said "not yet".
  const others = published - (mine && mine !== "pending" ? 1 : 0);
  if (mine === "pending") {
    return `You said it’s not published yet${others > 0 ? ` · ${count(others, "person", "people")} said it is` : ""}`;
  }
  if (state === "verified") return `Matches WhatsApp · ${count(published, "person", "people")} reported it`;
  if (mine === "match") {
    return `You confirmed it matches WhatsApp${others > 0 ? ` · ${count(others, "other report", "other reports")}` : ""}`;
  }
  if (mine) {
    return others > 0
      ? `You and ${count(others, "other", "others")} said it’s published on WhatsApp`
      : "You said it’s published on WhatsApp";
  }
  if (state === "pending") return "Reported as not published on WhatsApp yet";
  if (published > 0) return `${count(published, "person", "people")} said it’s published on WhatsApp`;
  return "No one has confirmed it’s on WhatsApp yet";
}

export function describeVerification(
  summary: VerificationSummary,
  open: OpenQuestion = null,
): VerificationView {
  const { state, eligible, prompt, mine, published, issues } = summary;
  const warn = issues > 0 || state === "conflict";
  const tone: VerificationTone =
    state === "outdated" ? "danger" : warn ? "warn" : state === "verified" ? "good" : "neutral";
  const caution = "Check WhatsApp before relying on this roster.";

  if (eligible && open === "compare" && canCompare(summary)) {
    return {
      mode: "compare",
      tone,
      title: "Does this roster match WhatsApp?",
      detail: warn ? caution : "Compare the names and positions on this page.",
    };
  }
  const wantsAnswer = state === "unknown" || (prompt && state !== "verified");
  if (eligible && (open === "ask" || (!mine && wantsAnswer))) {
    return {
      mode: "ask",
      tone,
      title: "Shift Roster published on WhatsApp?",
      detail: warn
        ? caution
        : published > 0 && !mine
          ? `${count(published, "person", "people")} said yes`
          : "Your answer helps the whole team.",
    };
  }
  return { mode: eligible ? "answered" : "read", tone, title: summaryLine(summary), detail: "" };
}

/** Hours after midnight IST on the duty date at which each shift ends. */
const SHIFT_END_HOUR: Record<ShiftCode, number> = { M: 13, A: 19, N: 31 };

/**
 * Whether reporting can be open for a shift: from 48 hours before the duty date
 * until the shift ends.  Mirrors the RPC, which has the final say; checking here
 * saves a request for every past or far-off day somebody browses.
 */
export function isVerificationOpen(isoDate: string, shift: ShiftCode, now: Date): boolean {
  const hours = (now.getTime() - Date.parse(`${isoDate}T00:00:00+05:30`)) / 3_600_000;
  return hours >= -48 && hours < SHIFT_END_HOUR[shift];
}

const SECOND = 1000;

/** How often to look again.  Quick where an answer is likely, slow for onlookers. */
export function verificationPollInterval(result: VerificationResult | undefined): number | false {
  if (!result) return false;
  if (isStale(result)) return 60 * SECOND;
  if (result.issues > 0 || result.state === "conflict") return 30 * SECOND;
  if (!result.prompt) return 300 * SECOND;
  return result.state === "verified" || !result.eligible ? 120 * SECOND : 30 * SECOND;
}

/** The RPC's refusals, in words that tell the person what to do. */
export function verificationErrorMessage(error: unknown): string {
  const message = String((error as { message?: unknown } | null)?.message ?? "");
  if (message.includes("Too many changes")) return "Too many changes. Try again in a minute.";
  if (message.includes("Reporting closed")) return "Reporting has closed for this shift.";
  if (message.includes("Report not permitted")) return "Only controllers on this shift can report.";
  return "Not saved. Check your connection and try again.";
}
