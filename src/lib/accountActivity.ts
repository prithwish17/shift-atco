import type { DashboardAccount } from "@/hooks/useDashboardAccounts";
import type { Observation } from "./monitoringReport";

export function includedEmployee(user: DashboardAccount) {
  return !user.missing && user.login !== "unregistered";
}

export function employeeReport(source: Observation[], byKey: ReadonlyMap<string, DashboardAccount> | null) {
  let unmatched = false;
  const rows = source.filter(row => {
    const user = byKey?.get(row.key);
    if (!user) {
      unmatched = true;
      return false;
    }
    return includedEmployee(user);
  });
  return { rows, unmatched };
}

export function accountActivity(users: DashboardAccount[], active: { key: string }[],
  byKey: ReadonlyMap<string, DashboardAccount> | null, updatedAt: number) {
  const accounts = users.filter(includedEmployee);
  const never = accounts.filter(u => u.last_sign_in_at === null)
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
  const signed = accounts.filter(u => u.last_sign_in_at && Date.parse(u.last_sign_in_at) >= updatedAt - 7 * 86400000)
    .sort((a, b) => Date.parse(b.last_sign_in_at!) - Date.parse(a.last_sign_in_at!));
  // Never subtract a partial set of active IDs from the employee directory.
  if (!byKey || byKey.size !== users.length || active.some(p => !byKey.has(p.key))) {
    return { never, signed, inactive: null };
  }
  const used = new Set(active.map(p => byKey.get(p.key)!.id));
  const inactive = accounts.filter(u => !used.has(u.id))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
  return { never, signed, inactive };
}
