/**
 * compliance/ladder.ts
 * ---------------------------------------------------------------------------
 * The preference ladder: which KIND of intervention to reach for, in what order.
 *
 * Ordering is lexicographic — rung, then fairness, then soft signals. Fairness can
 * never promote a candidate across a rung, and no accumulation of soft points can
 * outrank a better rung. That separation is deliberate: the previous engine summed
 * unbounded fairness penalties into the same band as ±10 preference nudges, so a
 * controller's exchange history silently decided which *strategy* won.
 *
 * Strategy preference within a rung is expressed as a fractional sub-rung (2.0 vs
 * 2.5) rather than an extra comparator step, keeping one ordering concept.
 */
import { addDays, format, parseISO } from "date-fns";

import { isOpeCode } from "@/lib/dutyConfig";
import type { SummaryScheduleMember } from "@/lib/supervisorAvailability";
import {
  cellKey,
  coverageShortfalls,
  groupsOf,
  mutationDelta,
  requiredFor,
  type CellKey,
  type CoverageShortfall,
} from "./coverage";
import { planImpact, safetyRank, type CellImpact, type PlanImpact } from "./manpower";
import { validatePlan, type DutyMutation } from "./planValidator";
import { classifyDuty, isClearOff, type EmployeeTimeline, type ShiftCode } from "./rosterState";
import { toLedgerEntry } from "./rules";
import type { LedgerEntry } from "./types";

/* ── Strategies ───────────────────────────────────────────────────────────── */

export type StrategyId =
  | "CALLIN_NIGHTOFF"
  | "SHORT_CYCLE"
  | "SWAP_COUNTERPART"
  | "NIGHT_BREAK"
  | "EXTRA_DUTY"
  | "GENERAL"
  | "CALLIN_REST"
  | "CLEAR_OFF";

export const STRATEGY_LABEL: Record<StrategyId, string> = {
  CALLIN_NIGHTOFF: "Night-off call-in",
  SHORT_CYCLE: "Afternoon to Night · four-day cycle",
  SWAP_COUNTERPART: "Counterpart swap",
  NIGHT_BREAK: "Night-break",
  EXTRA_DUTY: "Extra duty (OPE)",
  GENERAL: "General reserve",
  CALLIN_REST: "Rest-day call-in",
  CLEAR_OFF: "Clear-off (last resort)",
};

/**
 * Rung per target shift. Lower is preferred.
 *
 * Night: Night-off → Afternoon → General, per the operational rule that General is a
 * day-working reserve and pulling one onto nights is the most disruptive of the three.
 * Morning/Afternoon: counterpart day shift → night-break → extra duty → General.
 * Clear-off sits below everything on every shift (compiled rules E2).
 */
export const LADDER: Record<ShiftCode, Partial<Record<StrategyId, number>>> = {
  N: { CALLIN_NIGHTOFF: 1, SHORT_CYCLE: 2, SWAP_COUNTERPART: 2, GENERAL: 3, CALLIN_REST: 4, CLEAR_OFF: 5 },
  M: { SWAP_COUNTERPART: 1, NIGHT_BREAK: 2, EXTRA_DUTY: 3, GENERAL: 4, CALLIN_REST: 5, CLEAR_OFF: 6 },
  A: { SWAP_COUNTERPART: 1, NIGHT_BREAK: 2, EXTRA_DUTY: 3, GENERAL: 4, CALLIN_REST: 5, CLEAR_OFF: 6 },
};

/** Penalty added to a night-break that only relieves the first of its two days. */
const SINGLE_DAY_BREAK_SUBRUNG = 0.5;

/** The day shift that conventionally donates to a target shift. */
const COUNTERPART: Record<ShiftCode, ShiftCode> = { M: "A", A: "M", N: "A" };

/** Duty code written when a rest day is called in to cover a shift. */
const CALLIN_CODE: Record<ShiftCode, string> = { M: "M", A: "A", N: "N" };
const CLEAROFF_CODE: Record<ShiftCode, string> = { M: "CO+M", A: "CO+A", N: "CO+N" };

/* ── Fairness ─────────────────────────────────────────────────────────────── */

export interface FairnessHistory {
  exchangesYear: number;
  exchangesMonth: number;
  opeYear: number;
  opeMonth: number;
  nightBreaksYear: number;
  nightBreaksMonth: number;
}

export const EMPTY_FAIRNESS: FairnessHistory = {
  exchangesYear: 0,
  exchangesMonth: 0,
  opeYear: 0,
  opeMonth: 0,
  nightBreaksYear: 0,
  nightBreaksMonth: 0,
};

/**
 * One imposition counter, weighted for recency. Exchanges, extra duties and
 * night-breaks all count the same by default: the ask is rotation, and per-kind
 * weights invented without data are how these systems rot. The seam exists — the
 * registry can override the multipliers — but the default stays 1.
 */
export function fairnessLoad(h: FairnessHistory, weights = { exchange: 1, ope: 1, nightBreak: 1 }): number {
  const year = h.exchangesYear * weights.exchange + h.opeYear * weights.ope + h.nightBreaksYear * weights.nightBreak;
  const month =
    h.exchangesMonth * weights.exchange + h.opeMonth * weights.ope + h.nightBreaksMonth * weights.nightBreak;
  return year + 2 * month;
}

function fairnessReason(h: FairnessHistory): string {
  const parts = [
    h.exchangesYear > 0 ? `${h.exchangesYear} exchange${h.exchangesYear === 1 ? "" : "s"}` : null,
    h.opeYear > 0 ? `${h.opeYear} OPE` : null,
    h.nightBreaksYear > 0 ? `${h.nightBreaksYear} night-break${h.nightBreaksYear === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return parts.length === 0 ? "No prior duty changes this year" : `${parts.join(", ")} this year`;
}

/* ── Option shape ─────────────────────────────────────────────────────────── */

export interface CoverOption {
  id: string;
  strategy: StrategyId;
  strategyLabel: string;
  /** Ladder position; lower is preferred. Fractional for within-strategy preference. */
  rung: number;
  rationale: string;
  employeeId: string;
  name: string;
  team: string | null;
  rating: string | null;
  currentDutyCode: string | null;
  /** Duty code the controller ends up on for the target day. */
  targetDutyCode: string;
  /** True when the plan puts them on a compound (extra/OPE) duty. */
  createsOpe: boolean;
  mutations: DutyMutation[];
  ledger: LedgerEntry[];
  blocked: boolean;
  blockingFailures: LedgerEntry[];
  warnings: LedgerEntry[];
  coverageDelta: Map<CellKey, number>;
  shortfalls: CoverageShortfall[];
  /** Per-cell before → after against the minimum, both directions. */
  impact: PlanImpact;
  fairnessLoad: number;
  /** Rotation counters behind `fairnessLoad`, for the detail panel. */
  fairness: FairnessHistory;
  softScore: number;
}

const iso = (date: string, offset: number) => format(addDays(parseISO(date), offset), "yyyy-MM-dd");

/* ── Mutation proposal ────────────────────────────────────────────────────── */

interface Proposal {
  strategy: StrategyId;
  mutations: DutyMutation[];
  /** Added to the base rung, e.g. a night-break relieving only one of its two days. */
  subRung?: number;
  note?: string;
}

export type SecondDuty = "AUTO" | "M" | "A";

export interface ProposalContext {
  secondDuty?: SecondDuty;
  /** Current head-count per (date, shift, group) — used to pick the night-break's second day. */
  base: Map<CellKey, number>;
  member: SummaryScheduleMember;
}

/**
 * Every way this controller could cover the target shift.
 *
 * One person can yield more than one option: someone on an Afternoon can either be
 * swapped onto the Morning (rung 1, costs the Afternoon a body) or given extra duty
 * as M+A (rung 3, costs no coverage at all). Those are genuinely different choices
 * and the supervisor should see both.
 */
export function proposeOptions(
  tl: EmployeeTimeline,
  targetDate: string,
  targetShift: ShiftCode,
  ctx: ProposalContext,
): Proposal[] {
  const employeeId = tl.employeeId;
  const current = tl.dutyByDate.get(targetDate) ?? null;
  const today = classifyDuty(current);
  const at = (date: string, to: string): DutyMutation => ({
    employeeId,
    date,
    from: tl.dutyByDate.get(date) ?? null,
    to,
  });

  // Already on the shift, on leave, or unrostered — nothing to propose.
  if (today.kind === "leave" || today.kind === "none") return [];
  if (today.kind === "working" && today.shifts.includes(targetShift)) return [];

  const proposals: Proposal[] = [];

  if (today.general) {
    proposals.push({ strategy: "GENERAL", mutations: [at(targetDate, CALLIN_CODE[targetShift])] });
    return proposals;
  }

  if (today.kind === "working") {
    const counterpart = COUNTERPART[targetShift];

    const codeAt = (offset: number) => tl.dutyByDate.get(iso(targetDate, offset))?.trim().toUpperCase();
    if (targetShift === "N" && today.shifts.includes("A")) {
      // Keep the preceding Morning and rejoin the published rotation after
      // the replacement Afternoon. Never overwrite leave or compound duties.
      if (codeAt(0) !== "A") return [];
      if (codeAt(-1) === "M" || codeAt(1) === "N") {
        if (codeAt(-1) !== "M" || codeAt(1) !== "N" || codeAt(2) !== "NO" || codeAt(3) !== "CO") return [];
        return [{
          strategy: "SHORT_CYCLE",
          mutations: ["N", "NO", "CO", "A"].map((code, offset) => at(iso(targetDate, offset), code)),
          note: "Morning → Night → Night off → Clear off → Afternoon. The original roster resumes the next day.",
        }];
      }
    }

    if (today.shifts.includes(counterpart)) {
      // Straight swap onto the target shift.
      proposals.push({ strategy: "SWAP_COUNTERPART", mutations: [at(targetDate, CALLIN_CODE[targetShift])] });

      // …or keep them where they are and extend the duty across both day shifts.
      // Only M and A are contiguous; there is no legal Afternoon+Night compound.
      if (targetShift !== "N") {
        proposals.push({ strategy: "EXTRA_DUTY", mutations: [at(targetDate, "M+A")] });
      }
    }

    // Break a night to fill a day shift: work the night day and the night-off day,
    // leaving the clear-off intact. Only a plain Night off can become the second duty.
    if (targetShift !== "N" && current?.trim().toUpperCase() === "N") {
      const nextDay = iso(targetDate, 1);
      if (codeAt(1) === "NO") {
        const secondShift = pickSecondDayShift(ctx, nextDay, targetShift);
        const relievesBothDays = secondShift.short;
        proposals.push({
          strategy: "NIGHT_BREAK",
          mutations: [at(targetDate, CALLIN_CODE[targetShift]), at(nextDay, secondShift.shift)],
          subRung: relievesBothDays ? 0 : SINGLE_DAY_BREAK_SUBRUNG,
          // Name the shift the second duty actually lands on: `pickSecondDayShift`
          // is free to pick the OTHER day shift when that is the one short on D+1,
          // and reporting the target shift there described a duty nobody works.
          note: relievesBothDays
            ? `Relieves ${targetShift} on ${targetDate} and ${secondShift.shift} on ${nextDay}`
            : `Second duty on ${nextDay} is surplus to requirement`,
        });
      }
    }

    return proposals;
  }

  // Not working: a rest day. Clear-off is the last resort on every shift.
  if (isClearOff(current)) {
    proposals.push({ strategy: "CLEAR_OFF", mutations: [at(targetDate, CLEAROFF_CODE[targetShift])] });
    return proposals;
  }

  const onNightOff = (current ?? "").toUpperCase().includes("NO");
  if (targetShift === "N" && onNightOff) {
    proposals.push({ strategy: "CALLIN_NIGHTOFF", mutations: [at(targetDate, "NO+N")] });
    return proposals;
  }

  proposals.push({ strategy: "CALLIN_REST", mutations: [at(targetDate, CALLIN_CODE[targetShift])] });
  return proposals;
}

/**
 * Which day shift the second duty of a night-break should cover, and whether that
 * day actually needs the body. Prefers a shift where one of the controller's own
 * rating groups is short; otherwise mirrors the target shift and flags it surplus.
 */
function pickSecondDayShift(
  ctx: ProposalContext,
  date: string,
  targetShift: ShiftCode,
): { shift: ShiftCode; short: boolean } {
  const groups = groupsOf(ctx.member);
  const isShort = (shift: ShiftCode) =>
    groups.some((g) => (ctx.base.get(cellKey(date, shift, g)) ?? 0) < requiredFor(g, shift));

  if (ctx.secondDuty && ctx.secondDuty !== "AUTO") {
    return { shift: ctx.secondDuty, short: isShort(ctx.secondDuty) };
  }
  if (isShort(targetShift)) return { shift: targetShift, short: true };
  const other: ShiftCode = targetShift === "M" ? "A" : "M";
  if (isShort(other)) return { shift: other, short: true };
  return { shift: targetShift, short: false };
}

/* ── Soft signals ─────────────────────────────────────────────────────────── */

/**
 * The only signals left in the score. Strategy preference now lives in the rung and
 * fairness in its own comparator step, so PREF.SHIFT_FIT / PREF.GENERAL / PREF.CALLIN
 * / PREF.CLEAROFF are gone — the rung says all of that, without the scrambling.
 */
function softSignals(
  tl: EmployeeTimeline,
  member: SummaryScheduleMember,
  targetDate: string,
  fairness: FairnessHistory,
  asOf: string,
): LedgerEntry[] {
  const ledger: LedgerEntry[] = [];

  // Office Order 251024/88 §2 — an exchange is only permissible with an ATCO
  // holding a similar rating. The rating groups are that equivalence class.
  const groups = groupsOf(member).filter((g) => g !== "OCC");
  ledger.push(
    toLedgerEntry("OPS.ELIG", {
      verdict: groups.length > 0 ? "satisfied" : "violated",
      reason:
        groups.length > 0
          ? `Rated ${tl.rating ?? "—"} (${groups.join(", ")})`
          : `Rating ${tl.rating ?? "—"} maps to no operational group`,
    }),
  );

  // Office Order 251024/88 §1 — an ATCO must be given the chance to decline a duty
  // change at least 7 days ahead; silence counts as acceptance. A change made
  // inside that window removes the objection right, so it is worth surfacing.
  const noticeDays = Math.round(
    (parseISO(targetDate).getTime() - parseISO(asOf).getTime()) / 86_400_000,
  );
  const requiredNotice = 7;
  if (noticeDays < requiredNotice) {
    ledger.push(
      toLedgerEntry("OPS.NOTICE7", {
        verdict: "violated",
        reason:
          noticeDays < 0
            ? "Duty date is in the past"
            : `Only ${noticeDays} day(s) notice — inside the 7-day window in which the ATCO may decline`,
        observed: `${noticeDays}d`,
        threshold: `${requiredNotice}d`,
      }),
    );
  }

  const previous = classifyDuty(tl.dutyByDate.get(iso(targetDate, -1)));
  ledger.push(
    toLedgerEntry("FATIGUE.PREVDAY", {
      verdict: previous.kind === "working" ? "violated" : "satisfied",
      reason: previous.kind === "working" ? "Worked the previous day" : "Rested the previous day",
    }),
  );

  const breadth = tl.ratingSummary ? Object.values(tl.ratingSummary).filter(Boolean).length : 0;
  if (breadth > 1) {
    ledger.push(
      toLedgerEntry("PREF.MULTIRATING", {
        verdict: "satisfied",
        reason: `Multi-rated (${breadth} qualifications)`,
      }),
    );
  }

  // Explainability only — fairness ranks through its own comparator step and must
  // not leak points into the score.
  ledger.push(toLedgerEntry("PREF.FAIRNESS", { verdict: "na", reason: fairnessReason(fairness) }, 0));

  return ledger;
}

/* ── Option construction & ranking ────────────────────────────────────────── */

export interface BuildOptionsArgs {
  secondDuty?: SecondDuty;
  timeline: EmployeeTimeline;
  member: SummaryScheduleMember;
  targetDate: string;
  targetShift: ShiftCode;
  base: Map<CellKey, number>;
  fairness?: FairnessHistory;
  /** Reference date for the 7-day objection window. Defaults to today. */
  asOf?: string;
}

export function buildOptions({
  timeline,
  member,
  targetDate,
  targetShift,
  base,
  secondDuty,
  fairness = EMPTY_FAIRNESS,
  asOf = new Date().toISOString().slice(0, 10),
}: BuildOptionsArgs): CoverOption[] {
  const proposals = proposeOptions(timeline, targetDate, targetShift, { base, member, secondDuty });

  return proposals.map((proposal) => {
    const validation = validatePlan(timeline, proposal.mutations);
    const delta = mutationDelta(member, proposal.mutations);
    const shortfalls = coverageShortfalls(base, delta);
    const impact = planImpact(base, delta);

    const soft = softSignals(timeline, member, targetDate, fairness, asOf);
    const baseRung = LADDER[targetShift][proposal.strategy] ?? 99;
    const targetMutation = proposal.mutations.find((m) => m.date === targetDate);

    return {
      id: `${timeline.employeeId}::${proposal.strategy}`,
      strategy: proposal.strategy,
      strategyLabel: STRATEGY_LABEL[proposal.strategy],
      rung: baseRung + (proposal.subRung ?? 0),
      rationale: proposal.note ?? STRATEGY_LABEL[proposal.strategy],
      employeeId: timeline.employeeId,
      name: timeline.name,
      team: timeline.team,
      rating: timeline.rating,
      currentDutyCode: timeline.dutyByDate.get(targetDate) ?? null,
      targetDutyCode: targetMutation?.to ?? CALLIN_CODE[targetShift],
      createsOpe: proposal.mutations.some((m) => isOpeCode(m.to)),
      mutations: proposal.mutations,
      ledger: [...validation.introduced, ...validation.satisfied, ...sourceLedger(impact), ...soft],
      blocked: validation.blocked || impact.breaches.length > 0,
      blockingFailures: [...validation.blockingFailures, ...sourceFailures(impact)],
      warnings: validation.warnings,
      coverageDelta: delta,
      shortfalls,
      impact,
      fairnessLoad: fairnessLoad(fairness),
      fairness,
      softScore: soft.reduce((sum, e) => sum + e.points, 0),
    } satisfies CoverOption;
  });
}

/**
 * The verdict for one donor cell — the gate this whole feature turns on: taking a
 * body off the Morning to cover the Afternoon is only permissible while the Morning
 * still meets its own per-rating minimum without them.
 *
 * OCC has its own minimum inside group 3, so it gets its own rule id and the audit
 * trail names the constraint that actually decided, rather than lumping the two
 * together under the parent group.
 */
function sourceEntry(cell: CellImpact): LedgerEntry {
  const ruleId = cell.group === "OCC" ? "COVER.OCCMIN" : "COVER.SOURCE";
  const where = `${cell.label} on the ${cell.shiftLabel} of ${cell.date}`;

  if (cell.status === "breach") {
    return toLedgerEntry(ruleId, {
      verdict: "violated",
      reason: `Moving them off it drops ${where} to ${cell.after}, below the minimum of ${cell.required}`,
      observed: cell.after,
      threshold: cell.required,
    });
  }

  return toLedgerEntry(ruleId, {
    verdict: "satisfied",
    reason:
      cell.status === "at-minimum"
        ? `${where} holds at exactly its minimum of ${cell.required} without them — no margin left`
        : `${where} holds at ${cell.after} without them (minimum ${cell.required}, ${cell.headroomAfter} spare)`,
    observed: cell.after,
    threshold: cell.required,
  });
}

/** Blocking entries for donor cells the plan would push below their minimum. */
function sourceFailures(impact: PlanImpact): LedgerEntry[] {
  return impact.breaches.map(sourceEntry);
}

/**
 * The full source-shift verdict — the failures AND the cells that survive.
 *
 * A gate that only speaks up to refuse teaches supervisors to read silence as
 * "not checked". Every donor cell gets an explicit line either way, so the ledger
 * shows the Morning was tested and passed, not merely that nothing objected.
 */
function sourceLedger(impact: PlanImpact): LedgerEntry[] {
  return impact.releases.map(sourceEntry);
}

/**
 * Lexicographic: rung, then fairness, then donor resilience, then soft signals,
 * then name for stability. No step can be compensated by a later one.
 *
 * Resilience sits BELOW fairness deliberately. Every option that reaches the ranked
 * list has already passed the source-shift gate, so this step is not choosing
 * between safe and unsafe — it is breaking a tie between two equally legal picks by
 * preferring the one that leaves the roster with more room to absorb the next
 * request. Putting it above fairness would let a shift's staffing accident decide
 * who gets imposed on, which is exactly the coupling the rung/fairness split exists
 * to prevent.
 */
export function compareOptions(a: CoverOption, b: CoverOption): number {
  if (a.rung !== b.rung) return a.rung - b.rung;
  if (a.fairnessLoad !== b.fairnessLoad) return a.fairnessLoad - b.fairnessLoad;

  // Higher margin first. `safetyRank` maps "depletes nobody" to +Infinity, so the
  // difference is compared rather than subtracted — Infinity − Infinity is NaN.
  const marginA = safetyRank(a.impact?.safetyMargin ?? null);
  const marginB = safetyRank(b.impact?.safetyMargin ?? null);
  if (marginA !== marginB) return marginA > marginB ? -1 : 1;

  if (a.softScore !== b.softScore) return b.softScore - a.softScore;
  return a.name.localeCompare(b.name);
}

export function rankOptions(options: CoverOption[]): CoverOption[] {
  return [...options].sort(compareOptions);
}
