import { useCallback, useDeferredValue, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { addMonths, parseISO, startOfMonth } from "date-fns";
import { Calendar, CalendarRange, ChevronLeft, ChevronRight, Search, Table2 } from "lucide-react";

import { DashboardLayout } from "@/components/DashboardLayout";
import RosterViewTable from "@/components/RosterViewTable";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { normalizeEmployeeMatchName } from "@/lib/nameMatching";
import {
  SUPERVISOR_EMPTY_STATE_LARGE,
  SUPERVISOR_TOOLBAR_ICON_BUTTON,
} from "@/lib/supervisorTableTheme";
import { supabase } from "@/integrations/supabase/client";
import { availabilityReportQuery } from "@/data-access/availabilityReport";
import { useDashboardDate } from "@/hooks/useDashboardDate";
import { buildRosterMatrix, SHIFT_NAME_TO_DUTY_CODE, SHIFT_ORDER, type RosterMatrixData, type RosterMatrixRow } from "@/lib/rosterMatrix";
import { getDutyShiftMatches, normalizeTeamKey, type TeamDutyCode } from "@/lib/teamDutyRotation";
import { useNavigate } from "react-router-dom";
import { getSufficiencyColor, type SummaryScheduleMember } from "@/lib/supervisorAvailability";
import { useSupervisorScheduleMembers } from "@/hooks/useSupervisorScheduleMembers";
import { useToast } from "@/hooks/use-toast";
import { logSupervisorEdit } from "@/lib/supervisorAuditLog";

const SECTION_CONFIG = {
  ownTeam: { label: "OWN TEAM DUTY", minRows: 0, rowType: "ownTeam" as const },
  extra: { label: "EXTRA DUTY", minRows: 0, rowType: "extra" as const },
  normal: { label: "NORMAL DUTY", minRows: 0, rowType: "normal" as const },
  general: { label: "GENERAL DUTY", minRows: 0, rowType: "general" as const },
};

const INSTRUCTOR_SECTOR_ROWS = [
  "INSTR ADC",
  "INSTR APP",
  "INSTR ACC",
  "INSTR OCC",
  "INSTR PLR",
] as const;

const SHIFT_NAME_TO_CODE: Record<string, Extract<TeamDutyCode, "M" | "A" | "N">> = {
  Morning: "M",
  Afternoon: "A",
  Night: "N",
};

function normalizeUpper(value: string | null | undefined) {
  return String(value || "").trim().toUpperCase();
}

function pushUniqueValue(map: Map<string, string[]>, key: string, value: string) {
  if (!value) return;
  const existing = map.get(key) || [];
  if (!existing.includes(value)) {
    existing.push(value);
    map.set(key, existing);
  }
}

function hasCompoundDutyCode(dutyCode?: string | null) {
  return String(dutyCode || "").includes("+");
}

function isGeneralDutyMember(member: SummaryScheduleMember) {
  const dutyCode = normalizeUpper(member.duty_code);
  const dutyDescription = normalizeUpper(member.duty_description);
  return dutyCode === "G" || dutyCode === "GO" || dutyDescription.includes("GENERAL");
}

function memberDisplayName(member: Pick<SummaryScheduleMember, "employee_name" | "employee_id">) {
  return String(member.employee_name || member.employee_id || "").trim();
}

function buildStackedSectionRows(
  matrixData: RosterMatrixData,
  valuesByCell: Map<string, string[]>,
  config: { label: string; minRows: number; rowType: RosterMatrixRow["rowType"] },
) {
  const maxRowsNeeded = matrixData.dates.reduce((maxCount, dateColumn) => {
    const dateMax = SHIFT_ORDER.reduce((shiftMax, shiftName) => {
      const shiftCode = SHIFT_NAME_TO_DUTY_CODE[shiftName];
      const count = (valuesByCell.get(`${dateColumn.isoDate}::${shiftCode}`) || []).length;
      return Math.max(shiftMax, count);
    }, 0);

    return Math.max(maxCount, dateMax);
  }, 0);

  const rowCount = Math.max(config.minRows, maxRowsNeeded);
  if (rowCount === 0) return [];

  // Section header row
  const headerRow: RosterMatrixRow = {
    slNo: "",
    unit: config.label,
    cells: Array(matrixData.dates.length * SHIFT_ORDER.length).fill(""),
    rowType: "header",
  };

  // Person rows
  const rows = Array.from({ length: rowCount }, (_, i) => ({
    slNo: "",
    unit: `Person ${i + 1}`,
    cells: Array(matrixData.dates.length * SHIFT_ORDER.length).fill(""),
    rowType: config.rowType,
  } satisfies RosterMatrixRow));

  matrixData.dates.forEach((dateColumn, dateIndex) => {
    SHIFT_ORDER.forEach((shiftName, shiftIndex) => {
      const shiftCode = SHIFT_NAME_TO_DUTY_CODE[shiftName];
      const values = valuesByCell.get(`${dateColumn.isoDate}::${shiftCode}`) || [];

      values.forEach((value, valueIndex) => {
        if (!rows[valueIndex]) return;
        rows[valueIndex].cells[dateIndex * SHIFT_ORDER.length + shiftIndex] = value;
      });
    });
  });

  return [headerRow, ...rows];
}

function buildShiftTeamLookup(matrixData: RosterMatrixData) {
  const teamByCell = new Map<string, string>();

  matrixData.dates.forEach((dateColumn) => {
    SHIFT_ORDER.forEach((shiftName, shiftIndex) => {
      const shiftCode = SHIFT_NAME_TO_DUTY_CODE[shiftName];
      const teamCode = normalizeTeamKey(dateColumn.shiftCodes[shiftIndex]);
      teamByCell.set(`${dateColumn.isoDate}::${shiftCode}`, teamCode);
    });
  });

  return teamByCell;
}

function buildScheduleDutyRows(matrixData: RosterMatrixData, scheduleMembers: SummaryScheduleMember[]) {
  if (matrixData.dates.length === 0) return [] as RosterMatrixRow[];

  const activeDateKeys = new Set(matrixData.dates.map((dateColumn) => dateColumn.isoDate));
  const shiftTeamLookup = buildShiftTeamLookup(matrixData);
  const ownTeamValuesByCell = new Map<string, string[]>();
  const extraValuesByCell = new Map<string, string[]>();
  const normalValuesByCell = new Map<string, string[]>();
  const generalValuesByCell = new Map<string, string[]>();

  scheduleMembers.forEach((member) => {
    if (!activeDateKeys.has(member.duty_date)) return;

    const displayName = memberDisplayName(member);
    if (!displayName) return;

    const shiftMatches = getDutyShiftMatches(member.duty_code).filter(
      (shiftCode): shiftCode is Extract<TeamDutyCode, "M" | "A" | "N"> =>
        shiftCode === "M" || shiftCode === "A" || shiftCode === "N",
    );

    shiftMatches.forEach((shiftCode) => {
      const cellKey = `${member.duty_date}::${shiftCode}`;

      // Extra duty: compound duty codes (contains "+")
      if (hasCompoundDutyCode(member.duty_code)) {
        pushUniqueValue(extraValuesByCell, cellKey, displayName);
        return;
      }

      // General duty
      if (isGeneralDutyMember(member)) {
        pushUniqueValue(generalValuesByCell, cellKey, displayName);
        return;
      }

      const memberTeam = normalizeTeamKey(member.current_shift);
      const allottedTeam = shiftTeamLookup.get(cellKey);

      // Bug fix: G-shift members with a non-general duty code must appear in
      // Normal Duty (general-pool filling a regular slot). Previously they were
      // silently dropped, which made AVAIL. ATCOs > total names in lists.
      if (memberTeam === "G") {
        pushUniqueValue(normalValuesByCell, cellKey, displayName);
        return;
      }

      // Bug fix: if the roster matrix has no team assignment for this cell,
      // fall back to Own Team Duty instead of silently dropping the member.
      if (!allottedTeam) {
        pushUniqueValue(ownTeamValuesByCell, cellKey, displayName);
        return;
      }

      if (memberTeam === allottedTeam) {
        // Own team: same team, simple duty code
        pushUniqueValue(ownTeamValuesByCell, cellKey, displayName);
      } else {
        // Normal duty: different team, simple duty code
        pushUniqueValue(normalValuesByCell, cellKey, displayName);
      }
    });
  });

  return [
    ...buildStackedSectionRows(matrixData, ownTeamValuesByCell, SECTION_CONFIG.ownTeam),
    ...buildStackedSectionRows(matrixData, extraValuesByCell, SECTION_CONFIG.extra),
    ...buildStackedSectionRows(matrixData, normalValuesByCell, SECTION_CONFIG.normal),
    ...buildStackedSectionRows(matrixData, generalValuesByCell, SECTION_CONFIG.general),
  ];
}

/**
 * Build a map of candidate name lists per cell key for the Extra Duty section.
 * Rules:
 *   Morning cell (::M) → Afternoon-shift workers (duty resolves to "A")
 *   Afternoon cell (::A) → Morning-shift workers (duty resolves to "M")
 *   Night cell (::N) → Night-Off workers (duty_code === "NO")
 * Excludes names already assigned to that cell.
 */
function buildExtraDutyCandidates(
  matrixData: RosterMatrixData,
  scheduleMembers: SummaryScheduleMember[],
): Map<string, string[]> {
  const activeDateKeys = new Set(matrixData.dates.map((d) => d.isoDate));

  // Build set of already-assigned names per extra cell (compound codes + user selections)
  const assignedByCell = new Map<string, Set<string>>();
  scheduleMembers.forEach((member) => {
    if (!activeDateKeys.has(member.duty_date)) return;
    if (!hasCompoundDutyCode(member.duty_code)) return;
    const displayName = memberDisplayName(member);
    if (!displayName) return;
    const shiftMatches = getDutyShiftMatches(member.duty_code ?? "").filter(
      (s): s is "M" | "A" | "N" => s === "M" || s === "A" || s === "N",
    );
    shiftMatches.forEach((shiftCode) => {
      const key = `${member.duty_date}::${shiftCode}`;
      if (!assignedByCell.has(key)) assignedByCell.set(key, new Set());
      assignedByCell.get(key)!.add(displayName);
    });
  });

  const candidatesByCell = new Map<string, string[]>();

  scheduleMembers.forEach((member) => {
    if (!activeDateKeys.has(member.duty_date)) return;
    const displayName = memberDisplayName(member);
    if (!displayName) return;

    const dutyCode = normalizeUpper(member.duty_code);

    // Night-Off workers → candidates for Night column
    if (dutyCode === "NO") {
      const cellKey = `${member.duty_date}::N`;
      if (!assignedByCell.get(cellKey)?.has(displayName)) {
        pushUniqueValue(candidatesByCell, cellKey, displayName);
      }
      return;
    }

    // Skip members already doing extra (compound) duty
    if (hasCompoundDutyCode(member.duty_code)) return;

    const shiftMatches = getDutyShiftMatches(dutyCode).filter(
      (s): s is "M" | "A" | "N" => s === "M" || s === "A" || s === "N",
    );

    shiftMatches.forEach((shiftCode) => {
      // Cross-shift rule: Morning workers → Afternoon column, Afternoon workers → Morning column
      const targetShift: "M" | "A" | null =
        shiftCode === "M" ? "A" : shiftCode === "A" ? "M" : null;
      if (!targetShift) return;

      const cellKey = `${member.duty_date}::${targetShift}`;
      if (!assignedByCell.get(cellKey)?.has(displayName)) {
        pushUniqueValue(candidatesByCell, cellKey, displayName);
      }
    });
  });

  // Sort each candidate list alphabetically
  candidatesByCell.forEach((names, key) => {
    candidatesByCell.set(key, [...names].sort());
  });

  return candidatesByCell;
}

function memberKey(member: Pick<SummaryScheduleMember, "employee_id" | "employee_name">) {
  return member.employee_id || normalizeEmployeeMatchName(member.employee_name) || "unknown";
}

function matchesSummaryCategory(category: string, member: SummaryScheduleMember) {
  const rating = normalizeUpper(member.highest_rating);
  const designation = normalizeUpper(member.designation);
  const gender = normalizeUpper(member.gender);

  switch (category) {
    case "RSR+UBN":
      return rating === "RSR+UBN";
    case "RSR":
      return rating === "RSR" || (rating.startsWith("RSR+") && rating !== "RSR+UBN");
    case "ASR+RSR":
      return rating === "ASR+RSR";
    case "ASR+APP":
      return rating === "ASR+APP";
    case "ACC-PLR":
      return rating === "ACC-PLR";
    case "OCC+ACC-PLR":
      return rating === "OCC+ACC-PLR";
    case "ADC+ACC-PLR":
      return rating === "ADC+ACC-PLR";
    case "ACC-PLR+ACC-P":
      return rating === "ACC-PLR+ACC-P";
    case "ADC+ACC-P":
      return rating === "ADC+ACC-P";
    case "ACC-P+OCC":
      return rating === "ACC-P+OCC";
    case "OCC":
      return rating === "OCC";
    case "ADC/SMC":
      return rating === "ADC/SMC" || rating === "ADC" || rating === "SMC";
    case "ALPHA":
      return rating === "ALPHA" || designation.includes("ALPHA");
    case "SAR TRAINED ATCOs": {
      const rs = member.rating_summary || {};
      // Value may be "SAR", "YES", or other non-empty string — any non-empty value counts
      return Boolean(rs["SAR"] || rs["SAR & AIS"] || rs["AIS"]);
    }
    case "WSO": {
      const rs = member.rating_summary || {};
      return Boolean(rs["WSO"]);
    }
    case "FEMALE ATCOs IN SHIFT":
      // gender stored as "F" or "FEMALE" from employee data sync
      return gender === "F" || gender === "FEMALE";
    default:
      return false;
  }
}

function getInstructorQualificationKeys(member: SummaryScheduleMember) {
  const validityKeys = Object.keys(member.instructor_validity || {});
  const ojtiKeys = Object.entries(member.ojti || {})
    .filter(([, value]) => Boolean(value))
    .map(([key]) => key);

  return Array.from(new Set([...validityKeys, ...ojtiKeys].map((key) => normalizeUpper(key)).filter(Boolean)));
}

function matchesInstructorSector(category: (typeof INSTRUCTOR_SECTOR_ROWS)[number], member: SummaryScheduleMember) {
  const keys = getInstructorQualificationKeys(member);
  if (keys.length === 0) return false;

  switch (category) {
    case "INSTR ADC":
      return keys.some((key) => key.includes("ADC"));
    case "INSTR APP":
      return keys.some((key) => key.includes("APP"));
    case "INSTR ACC":
      return keys.some((key) => key.includes("ACC"));
    case "INSTR OCC":
      return keys.some((key) => key.includes("OCC"));
    case "INSTR PLR":
      return keys.some((key) => key.includes("PLR"));
    default:
      return false;
  }
}

function hasAnyInstructorQualification(member: SummaryScheduleMember) {
  return getInstructorQualificationKeys(member).length > 0;
}

function countUniqueMembers(members: SummaryScheduleMember[]) {
  return new Set(members.map(memberKey)).size;
}

// Rating hierarchy from highest to lowest for "HIGHEST RATING" summary
const RATING_RANK: string[] = [
  "RSR+UBN",
  "RSR",
  "ASR+RSR",
  "ASR+APP",
  "ACC-PLR",
  "OCC+ACC-PLR",
  "ADC+ACC-PLR",
  "ACC-PLR+ACC-P",
  "ADC+ACC-P",
  "ACC-P+OCC",
  "OCC",
  "ADC/SMC",
  "ADC",
  "SMC",
  "ALPHA",
];

function getHighestRating(members: SummaryScheduleMember[]): string {
  let bestRank = RATING_RANK.length;
  let bestLabel = "";
  const seen = new Set<string>();

  members.forEach((member) => {
    const key = memberKey(member);
    if (seen.has(key)) return;
    seen.add(key);

    const rating = normalizeUpper(member.highest_rating);
    if (!rating) return;

    const rank = RATING_RANK.indexOf(rating);
    if (rank !== -1 && rank < bestRank) {
      bestRank = rank;
      bestLabel = rating;
    }
  });

  return bestLabel;
}

// ── Manpower group definitions ───────────────────────────────────────────────
type GroupNum = 1 | 2 | 3 | 4 | 5;

const RATING_GROUPS: Record<GroupNum, { label: string; categories: string[] }> = {
  1: { label: "Group 1 — RSR", categories: ["RSR+UBN", "RSR"] },
  2: { label: "Group 2 — ASR", categories: ["ASR+RSR", "ASR+APP"] },
  3: { label: "Group 3 — ACC/OCC", categories: ["ACC-PLR", "OCC+ACC-PLR", "ADC+ACC-PLR", "ACC-PLR+ACC-P", "ADC+ACC-P", "ACC-P+OCC"] },
  4: { label: "Group 4 — ADC/SMC", categories: ["ADC/SMC"] },
  5: { label: "Group 5 — ALPHA", categories: ["ALPHA"] },
};

// OCC-related ratings used for the OCC constraint check
const OCC_RATING_CATEGORIES = ["OCC", "OCC+ACC-PLR", "ACC-P+OCC"];

const CATEGORY_TO_GROUP: Record<string, GroupNum> = {
  "RSR+UBN": 1, "RSR": 1,
  "ASR+RSR": 2, "ASR+APP": 2,
  "ACC-PLR": 3, "OCC+ACC-PLR": 3, "ADC+ACC-PLR": 3, "ACC-PLR+ACC-P": 3, "ADC+ACC-P": 3, "ACC-P+OCC": 3,
  "ADC/SMC": 4, "ALPHA": 5,
};

// [morning/afternoon minimum, night minimum]
const GROUP_SHIFT_MINIMUMS: Record<GroupNum, [number, number]> = {
  1: [12, 16], 2: [4, 4], 3: [11, 10], 4: [9, 9], 5: [11, 10],
};
const OCC_SHIFT_MINIMUMS: [number, number] = [4, 7]; // M/A >3 means >=4, N >6 means >=7

function buildSummaryRows(
  matrixData: RosterMatrixData,
  scheduleMembers: SummaryScheduleMember[],
): RosterMatrixRow[] {
  if (matrixData.dates.length === 0) return [];

  const activeDateKeys = new Set(matrixData.dates.map((dateColumn) => dateColumn.isoDate));
  const membersByCell = new Map<string, SummaryScheduleMember[]>();

  scheduleMembers.forEach((member) => {
    if (!activeDateKeys.has(member.duty_date)) return;
    // Bug fix: exclude members with no resolvable display name so AVAIL. ATCOs
    // count stays consistent with the duty lists, which also skip nameless members.
    if (!memberDisplayName(member)) return;

    getDutyShiftMatches(member.duty_code)
      .filter((shiftCode): shiftCode is Extract<TeamDutyCode, "M" | "A" | "N"> =>
        shiftCode === "M" || shiftCode === "A" || shiftCode === "N",
      )
      .forEach((shiftCode) => {
        const key = `${member.duty_date}::${shiftCode}`;
        const existing = membersByCell.get(key) || [];
        existing.push(member);
        membersByCell.set(key, existing);
      });
  });

  const ALL_COUNTED_CATEGORIES = [
    "AVAIL. ATCOs", "RSR+UBN", "RSR", "ASR+RSR", "ASR+APP",
    "ACC-PLR", "OCC+ACC-PLR", "ADC+ACC-PLR", "ACC-PLR+ACC-P", "ADC+ACC-P", "ACC-P+OCC",
    "OCC", "ADC/SMC", "ALPHA", "WSO", "SAR TRAINED ATCOs", "FEMALE ATCOs IN SHIFT",
    ...INSTRUCTOR_SECTOR_ROWS,
  ];

  // Fix 5: Pre-classify each unique member into their matching categories once.
  // Old approach: O(categories × cells × members) — matchesSummaryCategory ran
  // for every (category, cell) pair.
  // New approach: classify each unique member once → O(members × categories),
  // then count per cell by set-lookup → O(cells × members).
  const memberCats = new Map<string, Set<string>>();
  const getOrClassify = (member: SummaryScheduleMember): Set<string> => {
    const key = memberKey(member);
    let cats = memberCats.get(key);
    if (!cats) {
      cats = new Set<string>();
      for (const cat of ALL_COUNTED_CATEGORIES) {
        if (cat === "AVAIL. ATCOs") continue;
        const isInstructor = INSTRUCTOR_SECTOR_ROWS.includes(cat as (typeof INSTRUCTOR_SECTOR_ROWS)[number]);
        const matches = isInstructor
          ? matchesInstructorSector(cat as (typeof INSTRUCTOR_SECTOR_ROWS)[number], member)
          : matchesSummaryCategory(cat, member);
        if (matches) cats.add(cat);
      }
      memberCats.set(key, cats);
    }
    return cats;
  };

  // ── Pass 1: compute every category count per cell ───────────────────────
  const catCount = new Map<string, number>(); // key: `${cellKey}::${category}`
  for (const dateColumn of matrixData.dates) {
    for (const shiftName of SHIFT_ORDER) {
      const shiftCode = SHIFT_NAME_TO_CODE[shiftName];
      const cellKey = `${dateColumn.isoDate}::${shiftCode}`;
      const members = membersByCell.get(cellKey) || [];

      // AVAIL. ATCOs: unique member count (unchanged)
      catCount.set(`${cellKey}::AVAIL. ATCOs`, countUniqueMembers(members));

      // All other categories: build a per-category set of unique member keys using
      // the pre-classified category sets — one pass over members per cell.
      const perCatSeen = new Map<string, Set<string>>();
      for (const member of members) {
        const mk = memberKey(member);
        for (const cat of getOrClassify(member)) {
          let seen = perCatSeen.get(cat);
          if (!seen) { seen = new Set(); perCatSeen.set(cat, seen); }
          seen.add(mk);
        }
      }
      for (const cat of ALL_COUNTED_CATEGORIES) {
        if (cat === "AVAIL. ATCOs") continue;
        catCount.set(`${cellKey}::${cat}`, perCatSeen.get(cat)?.size ?? 0);
      }
    }
  }

  // ── Helpers that use the fully-populated catCount ─────────────────────
  const getCount = (cellKey: string, cat: string) => catCount.get(`${cellKey}::${cat}`) || 0;

  const getGroupTotal = (cellKey: string, gn: GroupNum) =>
    RATING_GROUPS[gn].categories.reduce((sum, cat) => sum + getCount(cellKey, cat), 0);

  const getOccTotal = (cellKey: string) =>
    OCC_RATING_CATEGORIES.reduce((sum, cat) => sum + getCount(cellKey, cat), 0);

  const getInstructorZeroHighlight = (count: number) =>
    count === 0 ? "bg-red-200 dark:bg-red-950/70" : "";

  const buildCatRow = (category: string): RosterMatrixRow => {
    const cells = matrixData.dates.flatMap((d) =>
      SHIFT_ORDER.map((s) => {
        const ck = `${d.isoDate}::${SHIFT_NAME_TO_CODE[s]}`;
        if (category === "HIGHEST RATING") return getHighestRating(membersByCell.get(ck) || []);
        return String(getCount(ck, category));
      }),
    );

    const cellColors = INSTRUCTOR_SECTOR_ROWS.includes(category as (typeof INSTRUCTOR_SECTOR_ROWS)[number])
      ? matrixData.dates.flatMap((d) =>
          SHIFT_ORDER.map((s) => {
            const ck = `${d.isoDate}::${SHIFT_NAME_TO_CODE[s]}`;
            return getInstructorZeroHighlight(getCount(ck, category));
          }),
        )
      : undefined;

    const displayLabel = INSTRUCTOR_SECTOR_ROWS.includes(category as (typeof INSTRUCTOR_SECTOR_ROWS)[number])
      ? category.replace(/^INSTR\s+/, "")
      : category;

    return { slNo: "", unit: displayLabel, rowType: "summary" as const, cells, cellColors };
  };

  const buildGroupHeader = (gn: GroupNum): RosterMatrixRow => {
    const [mMin, nMin] = GROUP_SHIFT_MINIMUMS[gn];
    const cells = matrixData.dates.flatMap((d) =>
      SHIFT_ORDER.map((s) => String(getGroupTotal(`${d.isoDate}::${SHIFT_NAME_TO_CODE[s]}`, gn))),
    );
    const cellColors = matrixData.dates.flatMap((d) =>
      SHIFT_ORDER.map((s) => {
        const ck = `${d.isoDate}::${SHIFT_NAME_TO_CODE[s]}`;
        return getSufficiencyColor(getGroupTotal(ck, gn), GROUP_SHIFT_MINIMUMS[gn][s === "Night" ? 1 : 0]);
      }),
    );
    return {
      slNo: "", unit: `${RATING_GROUPS[gn].label}  (M/A ≥${mMin}, N ≥${nMin})`,
      rowType: "header" as const, cells, cellColors,
    };
  };

  const buildOccHeader = (): RosterMatrixRow => ({
    slNo: "", unit: "OCC Constraint  (M/A >3, N >6)",
    rowType: "header" as const,
    cells: matrixData.dates.flatMap((d) =>
      SHIFT_ORDER.map((s) => String(getOccTotal(`${d.isoDate}::${SHIFT_NAME_TO_CODE[s]}`))),
    ),
    cellColors: matrixData.dates.flatMap((d) =>
      SHIFT_ORDER.map((s) => {
        const ck = `${d.isoDate}::${SHIFT_NAME_TO_CODE[s]}`;
        return getSufficiencyColor(getOccTotal(ck), OCC_SHIFT_MINIMUMS[s === "Night" ? 1 : 0]);
      }),
    ),
  });

  const buildInstructorHeader = (): RosterMatrixRow => ({
    slNo: "",
    unit: "Instructor Coverage",
    rowType: "header" as const,
    cells: matrixData.dates.flatMap((d) =>
      SHIFT_ORDER.map((s) => {
        const ck = `${d.isoDate}::${SHIFT_NAME_TO_CODE[s]}`;
        return String(countUniqueMembers((membersByCell.get(ck) || []).filter((member) => hasAnyInstructorQualification(member))));
      }),
    ),
    cellColors: matrixData.dates.flatMap((d) =>
      SHIFT_ORDER.map((s) => {
        const ck = `${d.isoDate}::${SHIFT_NAME_TO_CODE[s]}`;
        return getInstructorZeroHighlight(
          countUniqueMembers((membersByCell.get(ck) || []).filter((member) => hasAnyInstructorQualification(member))),
        );
      }),
    ),
  });

  // ── Assemble final output in grouped order ───────────────────────────────
  return [
    buildCatRow("AVAIL. ATCOs"),
    buildInstructorHeader(),
    ...INSTRUCTOR_SECTOR_ROWS.map((category) => buildCatRow(category)),
    // Group 1
    buildGroupHeader(1),
    buildCatRow("RSR+UBN"),
    buildCatRow("RSR"),
    // Group 2
    buildGroupHeader(2),
    buildCatRow("ASR+RSR"),
    buildCatRow("ASR+APP"),
    // Group 3
    buildGroupHeader(3),
    buildCatRow("ACC-PLR"),
    buildCatRow("OCC+ACC-PLR"),
    buildCatRow("ADC+ACC-PLR"),
    buildCatRow("ACC-PLR+ACC-P"),
    buildCatRow("ADC+ACC-P"),
    buildCatRow("ACC-P+OCC"),
    // OCC sub-constraint
    buildOccHeader(),
    buildCatRow("OCC"),
    // Group 4
    buildGroupHeader(4),
    buildCatRow("ADC/SMC"),
    // Group 5
    buildGroupHeader(5),
    buildCatRow("ALPHA"),
    // Ungrouped
    buildCatRow("WSO"),
    buildCatRow("SAR TRAINED ATCOs"),
    buildCatRow("FEMALE ATCOs IN SHIFT"),
  ];
}

const EMPTY_MEMBERS: SummaryScheduleMember[] = [];

export default function SupervisorRosterView() {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const today = useDashboardDate();
  const [month, setMonth] = useState<Date | null>(null);
  const [pickedDate, setPickedDate] = useState("");
  const [todayRequest, setTodayRequest] = useState(0);
  const deferredSearch = useDeferredValue(search);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const currentMonth = useMemo(() => startOfMonth(parseISO(today)), [today]);
  const targetMonthDate = month ?? currentMonth;

  function changeMonth(offset: number) {
    setMonth(addMonths(targetMonthDate, offset));
    setPickedDate("");
  }

  function prefetchReport() {
    void queryClient.prefetchQuery(availabilityReportQuery(queryClient, today.slice(0, 7)));
  }

  function jumpToToday() {
    setMonth(null);
    setPickedDate("");
    // A repeat click must scroll back even if today is already selected.
    setTodayRequest(request => request + 1);
  }

  // Only the calendar survives into this chart. Team labels come from the
  // five-team rotation and every displayed row comes from schedules.
  const matrixData = useMemo(() => buildRosterMatrix([], targetMonthDate), [targetMonthDate]);
  const { data: scheduleMembers = EMPTY_MEMBERS, isLoading, isError, refetch } = useSupervisorScheduleMembers(
    matrixData.dates[0].isoDate,
    matrixData.dates[matrixData.dates.length - 1].isoDate,
    true,
  );

  const { mutate: updateDuty } = useMutation({
    mutationFn: async ({ employeeCode, date, newDutyCode }: { employeeCode: string; date: string; newDutyCode: string; context?: string }) => {
      const { error } = await supabase
        .from("employee_schedules")
        .update({ duty_code: newDutyCode })
        .eq("employee_code", employeeCode)
        .eq("duty_date", date);
      if (error) throw error;
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["supervisor-schedule-members"] });
      const reportKey = ["daily-availability-report", variables.date.slice(0, 7)];
      void queryClient.cancelQueries({ queryKey: reportKey });
      void queryClient.invalidateQueries({ queryKey: reportKey });
      toast({
        title: "Schedule Updated",
        description: "Duty code was synchronized successfully.",
      });
      logSupervisorEdit({
        action: "update",
        table: "employee_schedules",
        description: variables.context
          ? `${variables.context}: ${variables.employeeCode} on ${variables.date} → ${variables.newDutyCode}`
          : `Schedule duty changed: ${variables.employeeCode} on ${variables.date} → ${variables.newDutyCode}`,
        recordId: `${variables.employeeCode}::${variables.date}`,
        after: { duty_code: variables.newDutyCode },
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Update Failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const onAddExtraDuty = useCallback((cellKey: string, name: string) => {
    const [date, shift] = cellKey.split("::");
    const member = scheduleMembers.find((m) => memberDisplayName(m) === name && m.duty_date === date);
    if (!member || !member.employee_id) return;

    let newDutyCode = "";
    if (shift === "M") newDutyCode = "A+M";
    else if (shift === "A") newDutyCode = "M+A";
    else if (shift === "N") newDutyCode = "NO+N";

    if (newDutyCode) {
      updateDuty({ employeeCode: member.employee_id, date, newDutyCode, context: `Mark extra duty (${shift})` });
    }
  }, [scheduleMembers, updateDuty]);

  const onRemoveExtraDuty = useCallback((cellKey: string, name: string) => {
    const [date, shift] = cellKey.split("::");
    const member = scheduleMembers.find((m) => memberDisplayName(m) === name && m.duty_date === date);
    if (!member || !member.employee_id) return;

    let revertCode = "";
    if (shift === "M") revertCode = "A";
    else if (shift === "A") revertCode = "M";
    else if (shift === "N") revertCode = "NO";

    if (revertCode) {
      updateDuty({ employeeCode: member.employee_id, date, newDutyCode: revertCode, context: `Remove extra duty / undo (${shift})` });
    }
  }, [scheduleMembers, updateDuty]);

  const data = useMemo<RosterMatrixData>(() => {
    if (!scheduleMembers.length) return matrixData;
    const scheduleDutyRows = buildScheduleDutyRows(matrixData, scheduleMembers);
    const summaryRows = buildSummaryRows(matrixData, scheduleMembers);

    let dutyRowCounter = 1;
    const numberedScheduleDutyRows = scheduleDutyRows.map((row) => {
      if (row.rowType === "header") {
        return {
          ...row,
          slNo: "",
        };
      }

      const nextRow = {
        ...row,
        slNo: String(dutyRowCounter),
      };

      dutyRowCounter += 1;
      return nextRow;
    });

    const topSummaryRows = summaryRows.map((row) => ({
      ...row,
      slNo: "",
    }));

    const combinedRows = [...topSummaryRows, ...numberedScheduleDutyRows];

    return {
      ...matrixData,
      rows: combinedRows,
    };
  }, [matrixData, scheduleMembers]);

  const extraDutyCandidates = useMemo(
    () => buildExtraDutyCandidates(matrixData, scheduleMembers),
    [matrixData, scheduleMembers],
  );

  const selectedDate = pickedDate || matrixData.dates.find(day => day.isoDate === today)?.date || "";

  return (
    <DashboardLayout role="supervisor">
      <div className="flex min-h-[520px] h-[calc(100dvh-7rem)] flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-slate-950 dark:text-white">Daily Availability Chart</h1>
          <Button
            className="h-9 rounded-lg bg-teal-700 px-3 text-xs text-white shadow-sm hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-700"
            onMouseEnter={prefetchReport}
            onFocus={prefetchReport}
            onPointerDown={prefetchReport}
            onClick={() => navigate("/supervisor/availability-report")}
          >
            <CalendarRange className="mr-2 size-4" />
            Summary view
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Month navigation */}
          <div className="flex h-9 items-center rounded-lg border bg-background px-1 shadow-sm">
            <button
              type="button"
              onClick={() => changeMonth(-1)}
              className={SUPERVISOR_TOOLBAR_ICON_BUTTON}
              aria-label="Previous month"
            >
              <ChevronLeft size={14} />
            </button>
            <div aria-live="polite" className="w-32 text-center text-sm font-semibold">
              {data.monthLabel}
            </div>
            <button
              type="button"
              onClick={() => changeMonth(1)}
              className={SUPERVISOR_TOOLBAR_ICON_BUTTON}
              aria-label="Next month"
            >
              <ChevronRight size={14} />
            </button>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={jumpToToday}
            className="h-9 rounded-lg border-teal-200 bg-teal-50 px-4 text-xs font-semibold text-teal-800 hover:bg-teal-100 hover:text-teal-900 dark:border-teal-800 dark:bg-teal-950 dark:text-teal-200 dark:hover:bg-teal-900"
          >
            Today
          </Button>

          {/* Jump to date */}
          <Select value={selectedDate} onValueChange={setPickedDate}>
            <SelectTrigger aria-label="Jump to date" className="h-9 w-36 rounded-lg border-slate-200 bg-white text-xs shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:w-40">
              <Calendar size={13} className="mr-1.5 shrink-0 text-slate-400 dark:text-slate-500" />
              <SelectValue placeholder="Jump to date" />
            </SelectTrigger>
            <SelectContent>
              {data.dates.map(({ date: dateValue }) => (
                <SelectItem key={dateValue} value={dateValue} className="text-xs">
                  {dateValue}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <div className="relative min-w-40 flex-1 sm:max-w-60">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <Input
              type="search"
              aria-label="Search employees"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search employees"
              className="h-9 rounded-lg bg-background pl-9 text-xs shadow-sm"
            />
          </div>
          <div className="flex items-center gap-3 text-xs text-muted-foreground sm:ml-auto">
            {[
              ["Below minimum", "bg-rose-400"],
              ["At minimum", "bg-amber-400"],
              ["Above minimum", "bg-emerald-500"],
            ].map(([label, color]) => (
              <span key={label} className="flex items-center gap-1.5">
                <span className={`size-2 rounded-full ${color}`} />{label}
              </span>
            ))}
          </div>
        </div>

        {isError ? (
          <div role="alert" className="grid flex-1 place-content-center justify-items-center gap-4 rounded-xl border bg-background">
            Unable to load availability for {data.monthLabel}.
            <Button variant="outline" onClick={() => void refetch()}>Retry</Button>
          </div>
        ) : isLoading ? (
          <div role="status" className="flex-1 overflow-hidden rounded-xl border bg-background">
            <div className="flex h-16 items-center gap-3 bg-slate-900 px-5 text-sm text-white">
              <Table2 className="size-4 motion-safe:animate-pulse" /> Loading availability…
            </div>
            {Array.from({ length: 14 }, (_, index) => (
              <div key={index} className="flex h-9 items-center gap-8 border-b px-4 motion-safe:animate-pulse">
                <div className="h-2 w-32 rounded bg-muted" />
                <div className="h-2 flex-1 rounded bg-muted" />
              </div>
            ))}
          </div>
        ) : !data.rows.length ? (
          <div className={SUPERVISOR_EMPTY_STATE_LARGE}>
            <div className="text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-slate-200/80 bg-white/80 text-slate-500 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <Table2 className="h-6 w-6" />
              </div>
              <h2 className="mt-4 text-lg font-semibold">No schedules for {data.monthLabel}</h2>
              <p className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">Choose another month or check back when schedules are available.</p>
            </div>
          </div>
        ) : (
          <RosterViewTable
            key={data.monthLabel}
            data={data}
            searchTerm={deferredSearch}
            selectedDate={selectedDate}
            todayRequest={todayRequest}
            extraDutyCandidates={extraDutyCandidates}
            onAddExtraDuty={onAddExtraDuty}
            onRemoveExtraDuty={onRemoveExtraDuty}
          />
        )}
      </div>
    </DashboardLayout>
  );
}
