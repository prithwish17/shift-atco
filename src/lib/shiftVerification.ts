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

const STATE_TITLE: Record<VerificationState, string> = {
  unknown: "Not yet confirmed on WhatsApp",
  pending: "Reported as not yet published",
  published: "Published · Match unverified",
  verified: "Employees confirm a match",
  disputed: "Possible discrepancy · Check WhatsApp",
  outdated: "May be outdated · Check WhatsApp",
  conflict: "Conflicting reports · Check WhatsApp",
};

const MY_ANSWER_TITLE: Record<VerificationAnswer, string> = {
  pending: "You reported it’s not published yet",
  published: "You reported it’s published on WhatsApp",
  match: "You confirmed a match",
  different: STATE_TITLE.disputed,
};

/** What the viewer can do.  `ask` and `compare` are the only ones that are questions. */
export type VerificationMode = "ask" | "compare" | "manage" | "read";
export type VerificationTone = "neutral" | "good" | "warn" | "danger";

export interface VerificationView {
  mode: VerificationMode;
  tone: VerificationTone;
  title: string;
  detail: string;
  /** Shorter wording for phones. */
  shortDetail: string;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function describeVerification(
  summary: VerificationSummary,
  { editing = false, skipped = false }: { editing?: boolean; skipped?: boolean } = {},
): VerificationView {
  const { state, eligible, prompt, mine, published, issues } = summary;
  const warn = issues > 0 || state === "conflict";
  const tone: VerificationTone =
    state === "outdated" ? "danger" : warn ? "warn" : state === "verified" ? "good" : "neutral";

  const wantsAnswer = state === "unknown" || (prompt && state !== "verified");
  const mode: VerificationMode = !eligible
    ? "read"
    : editing || (!mine && wantsAnswer)
      ? "ask"
      : mine === "published" && summary.compare && !skipped
        ? "compare"
        : "manage";

  const title =
    mode === "ask"
      ? "Shift Roster published on WhatsApp?"
      : mode === "compare"
        ? "Any discrepancies with the published roster?"
        : state === "unknown" && mine
          ? MY_ANSWER_TITLE[mine]
          : STATE_TITLE[state];

  const reports = [
    published > 0 && count(published, "report of publication", "reports of publication"),
    issues > 0 && count(issues, "discrepancy", "discrepancies"),
  ].filter(Boolean);
  const join = (...parts: string[]) => [...reports, ...parts].filter(Boolean).join(" · ");

  if (mode === "ask" || mode === "compare") {
    if (warn) {
      const text = join("Check WhatsApp before relying on this roster.");
      return { mode, tone, title, detail: text, shortDetail: text };
    }
    return {
      mode,
      tone,
      title,
      detail: join("Help your team spot outdated assignments."),
      shortDetail: join(mode === "compare" ? "Flag changes." : "Help flag changes."),
    };
  }

  const none = published === 0 && state !== "unknown" ? "No publication reports yet" : "";
  if (mode === "read" && state === "unknown") {
    return {
      mode,
      tone,
      title,
      detail: join("Controllers on this shift can report it."),
      shortDetail: join("Those on shift can report it."),
    };
  }
  return { mode, tone, title, detail: join(none), shortDetail: join(none) };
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
