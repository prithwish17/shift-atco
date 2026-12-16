import { useMemo } from "react";

import { useLeaveData } from "@/hooks/useLeaveData";
import { COMP_OFF_EXPIRY_WARNING_DAYS, DEFAULT_CL_BALANCE, DEFAULT_RH_BALANCE } from "@/lib/leaveConstants";
import { bucketIsoDaysByMonth, extractIsoLeaveDays, getExpiringCompOffs } from "@/utils/leaveYearSummary";
import type { CompOffHistoryEntry } from "@/utils/leaveCalculations";

export interface MyLeaveBalanceSummary {
  isLoading: boolean;
  /** False when the register has no row for this employee this year. */
  hasRecord: boolean;
  casual: { left: number; used: number; total: number };
  restricted: { left: number; used: number; total: number };
  compOff: { available: number; used: number; expired: number; earned: number };
  /** Unused comp-offs expiring within COMP_OFF_EXPIRY_WARNING_DAYS, soonest first. */
  expiringCompOffs: CompOffHistoryEntry[];
}

const countDays = (months: string[][]) => months.reduce((sum, days) => sum + days.length, 0);

/**
 * The dashboard's read-only view of this year's CL / RH / comp-off balances.
 *
 * It reads the same register query and counts the same way as the Leave page
 * (EmployeeLeavePage's balance tiles and comp-off expiry rail), so the
 * dashboard's figures and the page its tile opens always agree.  Nothing here
 * writes.
 *
 * `employeeEmpId` must be `null` until the profile has loaded: `useLeaveData`
 * only holds back for `null`, and `undefined` would fetch every employee.
 */
export function useMyLeaveBalanceSummary(employeeEmpId: string | null): MyLeaveBalanceSummary {
  const year = new Date().getFullYear();
  const { data, leaveQuery } = useLeaveData(year, employeeEmpId);

  return useMemo(() => {
    const record = employeeEmpId ? data.find((row) => row.empId === employeeEmpId) ?? null : null;

    if (!record) {
      return {
        isLoading: employeeEmpId === null || leaveQuery.isLoading,
        hasRecord: false,
        casual: { left: DEFAULT_CL_BALANCE, used: 0, total: DEFAULT_CL_BALANCE },
        restricted: { left: DEFAULT_RH_BALANCE, used: 0, total: DEFAULT_RH_BALANCE },
        compOff: { available: 0, used: 0, expired: 0, earned: 0 },
        expiringCompOffs: [],
      };
    }

    // A half-day CL (1st or 2nd half) takes ½ from the balance.
    const casualUsed =
      countDays(bucketIsoDaysByMonth(extractIsoLeaveDays(record.casualLeave, ["date", "leaveApplied"]), year)) +
      0.5 * countDays(bucketIsoDaysByMonth(extractIsoLeaveDays(record.halfCasualLeave, ["date"]), year));
    const restrictedUsed = countDays(
      bucketIsoDaysByMonth(extractIsoLeaveDays(record.restrictedHolidays, ["date", "leaveApplied"]), year),
    );

    const ledger = record.compOffEntries.filter((row) => !row.hideDates);
    const available = ledger.filter((row) => row.status === "available").length;
    const used = ledger.filter((row) => row.status === "used").length;
    const expired = ledger.filter((row) => row.status === "expired").length;

    return {
      isLoading: false,
      hasRecord: true,
      casual: { left: Math.max(DEFAULT_CL_BALANCE - casualUsed, 0), used: casualUsed, total: DEFAULT_CL_BALANCE },
      restricted: {
        left: Math.max(DEFAULT_RH_BALANCE - restrictedUsed, 0),
        used: restrictedUsed,
        total: DEFAULT_RH_BALANCE,
      },
      compOff: { available, used, expired, earned: available + used + expired },
      expiringCompOffs: getExpiringCompOffs(ledger, COMP_OFF_EXPIRY_WARNING_DAYS),
    };
  }, [data, employeeEmpId, leaveQuery.isLoading, year]);
}
