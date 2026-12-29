import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';

import { supabase } from '@/integrations/supabase/client';
import { getFunctionsProxyBaseUrl } from '@/lib/appConfig';
import { logSupervisorEdit } from '@/lib/supervisorAuditLog';
import {
    fetchLeaveDiscrepancies,
    groupBacklogRuns,
    type BacklogItem,
} from '@/lib/leaveReconciliation';

/**
 * Supervisor-facing backlog clearing.
 *
 * The ~1000 outstanding leave applications survive only as roster markers, so the
 * queue is derived from the shared reconciliation detector rather than stored:
 * an item disappears from the queue the moment it is cleared, with no extra state
 * to keep in sync.
 */

/** A conflict the RPC reports instead of raising, so a long run keeps going. */
export interface BackfillConflict {
    kind:
        | 'unknown_employee'
        | 'invalid_range'
        | 'overlap'
        | 'comp_off_required'
        | 'comp_off_shortfall'
        | 'comp_off_invalid'
        | 'comp_off_already_used';
    message: string;
    leave_request_id?: string;
    leave_type?: string;
    start_date?: string;
    end_date?: string;
    status?: string;
    count?: number;
}

export interface BackfillWarning {
    kind: string;
    date?: string;
    message: string;
}

export interface BackfillResult {
    ok: boolean;
    leave_request_id?: string;
    records_written?: number;
    schedule_days_written?: number;
    comp_off_allocated?: number;
    ch_credits?: number;
    warnings?: BackfillWarning[];
    conflict?: BackfillConflict;
}

export interface BackfillInput {
    employeeCode: string;
    employeeName?: string;
    leaveType: string;
    startDate: string;
    endDate: string;
    totalDays: number;
    reason?: string;
    /** employee_leave_records ids this COMP_OFF request consumes. */
    compOffRecordIds?: string[];
    /** [{ date, holiday_id }] — excluded from deduction, credited as comp-off. */
    chCompOffDates?: Array<{ date: string; holiday_id?: string | null }>;
    actualRhDate?: string | null;
    batchId?: string | null;
    auditReason?: string;
    /** Consume comp-off already marked used outside the app. Audited. */
    allowUsedCompOff?: boolean;
    team?: string;
}

/** The backlog queue for a month, collapsed into per-employee date runs. */
export function useLeaveBacklog(monthStart: string, monthEnd: string) {
    return useQuery({
        queryKey: ['leave-backlog', monthStart, monthEnd],
        staleTime: 2 * 60 * 1000,
        queryFn: async () => {
            const rows = await fetchLeaveDiscrepancies(monthStart, monthEnd);
            const items = groupBacklogRuns(rows);
            return { items, rows, total: items.length };
        },
    });
}

/** Open a batch so a clearing session can be reviewed (or rolled back) as a unit. */
export function useOpenBackfillBatch() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: async (note?: string) => {
            const { data: { user } } = await supabase.auth.getUser();
            const { data: profile } = await supabase
                .from('profiles')
                .select('full_name')
                .eq('id', user?.id ?? '')
                .maybeSingle();

            const { data, error } = await supabase
                .from('leave_backfill_batches')
                .insert({
                    created_by: user?.id ?? null,
                    created_by_name: profile?.full_name ?? null,
                    note: note ?? null,
                })
                .select()
                .single();
            if (error) throw error;
            return data as { id: string };
        },
        onSuccess: () => {
            qc.invalidateQueries({ queryKey: ['leave-backfill-batches'] });
        },
    });
}

export function useCloseBackfillBatch() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: async ({ batchId, months }: { batchId: string; months: string[] }) => {
            const { error } = await supabase
                .from('leave_backfill_batches')
                .update({ status: 'closed', closed_at: new Date().toISOString() })
                .eq('id', batchId);
            if (error) throw error;

            await invalidateLeaveRosterCache(months);
        },
        onSuccess: () => {
            qc.invalidateQueries({ queryKey: ['leave-backfill-batches'] });
            qc.invalidateQueries({ queryKey: ['leave-backlog'] });
        },
    });
}

/**
 * Clear one backlog item.
 *
 * Data problems come back as `{ ok: false, conflict }` rather than throwing, so a
 * supervisor working through hundreds of rows sees the bad one inline and keeps
 * moving. Only permission failures throw.
 */
export function useBackfillLeaveEntry() {
    const qc = useQueryClient();

    return useMutation({
        mutationFn: async (input: BackfillInput): Promise<BackfillResult> => {
            const { data, error } = await supabase.rpc('backfill_leave_entry', {
                p_employee_code: input.employeeCode,
                p_leave_type: input.leaveType,
                p_start_date: input.startDate,
                p_end_date: input.endDate,
                p_total_days: input.totalDays,
                p_reason: input.reason ?? null,
                p_applied_at: null,
                p_comp_off_record_ids: input.compOffRecordIds ?? null,
                p_ch_comp_off_dates: input.chCompOffDates ?? null,
                p_actual_rh_date: input.actualRhDate ?? null,
                p_batch_id: input.batchId ?? null,
                p_audit_reason: input.auditReason ?? null,
                p_allow_used_comp_off: input.allowUsedCompOff ?? false,
            });
            if (error) throw error;

            const result = data as unknown as BackfillResult;

            if (result?.ok) {
                // Mirrors every other supervisor mutation in the app. The durable
                // trail is leave_audit_log, written inside the RPC.
                logSupervisorEdit({
                    action: 'insert',
                    table: 'leave_requests',
                    description: `Backfilled ${input.leaveType} for ${input.employeeCode} ${input.startDate}..${input.endDate}`,
                    recordId: result.leave_request_id,
                    after: {
                        leave_type: input.leaveType,
                        start_date: input.startDate,
                        end_date: input.endDate,
                        total_days: input.totalDays,
                    },
                });
            }

            return result;
        },
        onSuccess: (result) => {
            if (!result?.ok) return;
            qc.invalidateQueries({ queryKey: ['leave-backlog'] });
            qc.invalidateQueries({ queryKey: ['leave-discrepancy-page'] });
            qc.invalidateQueries({ queryKey: ['leave-requests'] });
            qc.invalidateQueries({ queryKey: ['leave-records'] });
            qc.invalidateQueries({ queryKey: ['leave-sheet-push-queue'] });
        },
    });
}

/** Correct an existing request by superseding it (see amend_leave_request). */
export function useAmendLeaveRequest() {
    const qc = useQueryClient();

    return useMutation({
        mutationFn: async (input: BackfillInput & { leaveRequestId: string }) => {
            const { data, error } = await supabase.rpc('amend_leave_request', {
                p_leave_request_id: input.leaveRequestId,
                p_leave_type: input.leaveType,
                p_start_date: input.startDate,
                p_end_date: input.endDate,
                p_total_days: input.totalDays,
                p_reason: input.reason ?? null,
                p_comp_off_record_ids: input.compOffRecordIds ?? null,
                p_ch_comp_off_dates: input.chCompOffDates ?? null,
                p_actual_rh_date: input.actualRhDate ?? null,
                p_audit_reason: input.auditReason ?? null,
                p_allow_used_comp_off: input.allowUsedCompOff ?? false,
            });
            if (error) throw error;
            return data as unknown as BackfillResult;
        },
        onSuccess: () => {
            qc.invalidateQueries({ queryKey: ['leave-backlog'] });
            qc.invalidateQueries({ queryKey: ['leave-discrepancy-page'] });
            qc.invalidateQueries({ queryKey: ['leave-requests'] });
            qc.invalidateQueries({ queryKey: ['leave-records'] });
        },
    });
}

export interface BalanceRecomputeResult {
    user_id: string;
    year: number;
    dry_run: boolean;
    /** 'register' normally; 'leave_requests' for an employee with no employee code. */
    basis?: 'register' | 'leave_requests';
    cl: { before: number | null; after: number; used: number };
    rh: { before: number | null; after: number; used: number };
}

/**
 * Derive CL/RH balances from the leave register — the same rows the apply form
 * and the leave page count, sheet history and app approvals alike.
 *
 * Backfill deliberately does not deduct as it goes — deduct_leave_balance() raises
 * on insufficient balance, so a thousand historical entries would abort constantly
 * and leave balances half-applied. Balances are reconciled here instead, once the
 * history is in. `dryRun` powers the preview diff.
 */
export function useRecomputeLeaveBalance() {
    const qc = useQueryClient();

    return useMutation({
        mutationFn: async (input: { userId: string; year: number; dryRun?: boolean }) => {
            const { data, error } = await supabase.rpc('recompute_leave_balance', {
                p_user_id: input.userId,
                p_year: input.year,
                p_dry_run: input.dryRun ?? false,
            });
            if (error) throw error;
            return data as unknown as BalanceRecomputeResult;
        },
        onSuccess: (result) => {
            if (result?.dry_run) return;
            qc.invalidateQueries({ queryKey: ['leave-balances'] });
            qc.invalidateQueries({ queryKey: ['leave-data-structured'] });
        },
    });
}

/**
 * Settle one sheet-vs-app disagreement.
 *
 * `keep_app` discards what the sheet sent; `accept_sheet` applies it. Either way
 * the row stays app-owned, so the sheet's stale-row purge still cannot delete it,
 * and the decision lands in leave_audit_log.
 */
export function useResolveSheetConflict() {
    const qc = useQueryClient();

    return useMutation({
        mutationFn: async (input: {
            recordId: string;
            resolution: 'keep_app' | 'accept_sheet';
            reason?: string;
        }) => {
            const { data, error } = await supabase.rpc('resolve_leave_sheet_conflict', {
                p_record_id: input.recordId,
                p_resolution: input.resolution,
                p_reason: input.reason ?? null,
            });
            if (error) throw error;
            return data as unknown as { ok: boolean; resolution?: string; message?: string };
        },
        onSuccess: () => {
            qc.invalidateQueries({ queryKey: ['leave-discrepancy-page'] });
            qc.invalidateQueries({ queryKey: ['leave-backlog'] });
            qc.invalidateQueries({ queryKey: ['leave-records'] });
        },
    });
}

/**
 * Drop the Redis copy of the approved-leave roster for the months just touched.
 *
 * lib/leave/roster.ts caches for 10 minutes, and nothing invalidates it today, so
 * without this a supervisor would clear a backlog and still see the old list.
 * Fire-and-forget: a cache miss must never fail a batch.
 */
async function invalidateLeaveRosterCache(months: string[]) {
    if (months.length === 0) return;
    try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) return;

        // Matches CacheKeys.leaveRoster(month, team) in lib/redis.ts. The
        // team-scoped variants are separate keys, so clear the ones we know about.
        const keys = months.flatMap((month) => [`leave:${month}`]);

        await fetch(`${getFunctionsProxyBaseUrl()}/api/cache/invalidate`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${session.access_token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ keys }),
        });
    } catch {
        // Cache invalidation is best-effort; the TTL is 10 minutes regardless.
    }
}

/** Months (yyyy-MM) covered by a set of cleared items, for cache invalidation. */
export function monthsForItems(items: Array<Pick<BacklogItem, 'startDate' | 'endDate'>>): string[] {
    const months = new Set<string>();
    for (const item of items) {
        months.add(format(new Date(item.startDate), 'yyyy-MM'));
        months.add(format(new Date(item.endDate), 'yyyy-MM'));
    }
    return [...months];
}

/* ─── Leave balance ────────────────────────────────────────────────────────── */

/**
 * The CL/RH balance for one employee, derived the same way a commit would.
 *
 * Worth being explicit about what this is for: backfill does NOT check or deduct
 * a balance. deduct_leave_balance() raises on insufficient balance, so a
 * thousand historical entries would abort constantly and leave balances
 * half-applied — recompute_leave_balance() derives them afterwards instead, as
 * `12 − CL taken` in the register for the year (a half day counts ½).
 *
 * Nothing therefore stops a supervisor recording a 13th CL day. This puts the
 * number in front of them at the moment it matters. It calls the same RPC with
 * `p_dry_run`, rather than counting rows separately, so the figure shown is
 * exactly the one a recompute would write.
 */
export function useEmployeeLeaveBalance(employeeCode?: string | null, year?: number) {
    const targetYear = year ?? new Date().getFullYear();

    return useQuery({
        queryKey: ['leave-balance-preview', employeeCode, targetYear],
        enabled: !!employeeCode,
        staleTime: 60 * 1000,
        queryFn: async (): Promise<BalanceRecomputeResult | null> => {
            if (!employeeCode) return null;

            const { data: profile, error: profileError } = await supabase
                .from('profiles')
                .select('id')
                .eq('employee_id', employeeCode)
                .maybeSingle();

            if (profileError) throw profileError;
            if (!profile?.id) return null;   // sheet-only employee, no auth user to key on

            const { data, error } = await supabase.rpc('recompute_leave_balance', {
                p_user_id: profile.id,
                p_year: targetYear,
                p_dry_run: true,
            });
            if (error) throw error;
            return data as unknown as BalanceRecomputeResult;
        },
    });
}

/* ─── Google Sheet write-back ──────────────────────────────────────────────── */

export interface SheetPushChange {
    cell: string;
    section: string;
    from: string;
    to: string;
}

/** A cell the sheet already holds a different value in — left as it is. */
export interface SheetPushConflict {
    cell: string;
    section: string;
    sheet: string;
    app: string;
}

/** Leave cancelled in the app that the clerk has to remove from the sheet. */
export interface SheetManualRemoval {
    empId: string;
    category: string;
    date: string;
    reason: string;
}

export interface SheetPushResult {
    ok: boolean;
    dryRun: boolean;
    mode: string;
    spreadsheet?: string;
    sheet?: string;
    source?: string;
    year?: number;
    requestId?: string | null;
    cellsChanged: number;
    rowsWritten?: number;
    conflicts?: number;
    concurrentEdits?: number;
    writeLogError?: string | null;
    employees: { received: number; matched: number; changed: number; unmatched: number };
    results: Array<{
        empId: string;
        name: string;
        row: number;
        cellsChanged: number;
        changes?: SheetPushChange[];
        conflicts?: SheetPushConflict[];
        concurrentEdit?: boolean;
        warnings: string[];
    }>;
    unmatched: Array<{ empId: string; name: string; reason: string }>;
    registerRows?: number;
    skippedCategories?: Array<{ category: string; count: number }>;
    /** Fingerprint of the previewed payload; a commit must send it back. */
    payloadHash?: string;
    manualRemovals?: SheetManualRemoval[];
    /** Employees with app changes the sheet has not been sent. */
    pendingCount?: number;
    /** Values sent that are not on the sheet afterwards, in words. */
    notWritten?: string[];
    /** An automatic push, on a deployment where they are switched off. */
    disabled?: boolean;
    note?: string;
}

interface SheetPushInput {
    dryRun?: boolean;
    /** Only employees with app changes queued for the sheet. */
    pendingOnly?: boolean;
    expectedHash?: string;
    empIds?: string[];
    /** Write what the app recorded for `empIds` now, without a preview. */
    auto?: boolean;
}

export async function sendLeaveToSheet(input: SheetPushInput): Promise<SheetPushResult> {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error('Not signed in');

    const res = await fetch(`${getFunctionsProxyBaseUrl()}/api/leave/sheet-push`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            dryRun: input.dryRun !== false,
            pendingOnly: input.pendingOnly ?? false,
            expectedHash: input.expectedHash,
            empIds: input.empIds,
            auto: input.auto,
        }),
    });

    const payload = await res.json().catch(() => null);
    if (!res.ok || !payload || payload.error) {
        throw new Error(payload?.error || `Push failed (${res.status})`);
    }
    return payload as SheetPushResult;
}

/**
 * Push the register into the live ATTENDANCE sheet.
 *
 * Goes through lib/leave/sheetPush.ts rather than calling the Apps Script
 * directly: the write token must not reach the browser, and Apps Script /exec
 * redirects in a way browsers cannot follow for a cross-origin POST anyway.
 *
 * Defaults to a dry run. A write takes `dryRun: false` plus the `expectedHash`
 * the preview returned, and is refused if the register changed in between.
 * The year is always the live sheet's; merge is the only mode.
 */
export function usePushLeaveToSheet() {
    const qc = useQueryClient();
    return useMutation({
        mutationFn: (input: Omit<SheetPushInput, 'auto'>) => sendLeaveToSheet(input),
        onSuccess: (result) => {
            if (!result.dryRun) qc.invalidateQueries({ queryKey: ['leave-sheet-push-queue'] });
        },
    });
}

/** How many employees have app changes the sheet has not been sent. */
export function useLeaveSheetPushQueueCount() {
    return useQuery({
        queryKey: ['leave-sheet-push-queue', 'count'],
        staleTime: 60 * 1000,
        queryFn: async () => {
            const { count, error } = await supabase
                .from('leave_sheet_push_queue')
                .select('emp_id', { count: 'exact', head: true });
            if (error) throw error;
            return count ?? 0;
        },
    });
}
