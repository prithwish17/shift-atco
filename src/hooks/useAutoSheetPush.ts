import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { sendLeaveToSheet, type SheetPushResult } from '@/hooks/useLeaveBacklog';

export type AutoSheetStatus =
    | { state: 'idle' }
    | { state: 'sending'; names: string }
    | { state: 'done'; message: string }
    | { state: 'attention'; message: string; details: string[] };

export interface AutoSheetEmployee {
    code: string;
    name: string;
}

/** Turn a push result into what the supervisor needs to know. */
export function summariseAutoPush(result: SheetPushResult, names: string): AutoSheetStatus {
    // "EL" simply has no column on this sheet. "RH (holiday not recorded)" or
    // "CL (2025)" is an entry that should have gone somewhere and did not.
    const skipped = result.skippedCategories ?? [];
    const plain = skipped.filter((c) => !c.category.includes('('));
    const details = [
        ...(result.notWritten ?? []),
        ...skipped.filter((c) => c.category.includes('(')).map((c) => `Not sent to the sheet: ${c.count} ${c.category}`),
        ...(result.manualRemovals ?? []).map(
            (r) => `Cancelled in the app, remove from the sheet by hand: ${r.category} ${r.date}`),
        ...(result.writeLogError ? [`Written, but APP_WRITE_LOG was not updated: ${result.writeLogError}`] : []),
    ];
    const cells = result.cellsChanged;
    const written = cells
        ? `Google Sheet updated for ${names} (${cells} cell${cells === 1 ? '' : 's'})`
        : `Google Sheet: nothing new to write for ${names}`;
    return details.length
        ? { state: 'attention', message: `${written}. Please check:`, details }
        : {
            state: 'done',
            message: `${written}.` + (plain.length ? ` No sheet column for ${plain.map((c) => c.category).join(', ')}.` : ''),
        };
}

/**
 * Sends saved backlog entries to the Google Sheet straight away.
 *
 * The entry is already safe in the register before this runs, so a failure here
 * never undoes it: the employee stays in leave_sheet_push_queue and is sent
 * again with the next entry, or by hand from the dialog. Sends run one after
 * another, because the sheet's script takes one writer at a time.
 */
export function useAutoSheetPush() {
    const qc = useQueryClient();
    const [status, setStatus] = useState<AutoSheetStatus>({ state: 'idle' });
    const waiting = useRef(new Map<string, string>());
    const running = useRef(false);

    const push = useCallback(async (employee: AutoSheetEmployee) => {
        waiting.current.set(employee.code, employee.name);
        if (running.current) return;     // the loop below picks it up
        running.current = true;

        try {
            while (waiting.current.size) {
                const batch = new Map(waiting.current);
                waiting.current.clear();
                const names = batch.size > 2 ? `${batch.size} employees` : [...batch.values()].join(' and ');
                setStatus({ state: 'sending', names });
                try {
                    const result = await sendLeaveToSheet({ auto: true, empIds: [...batch.keys()] });
                    setStatus(result.disabled ? { state: 'idle' } : summariseAutoPush(result, names));
                } catch (err) {
                    // Keep them for the next save; the loop must not spin on a dead sheet.
                    const later = new Map([...batch, ...waiting.current]);
                    const arrived = waiting.current.size > 0;
                    waiting.current = later;
                    setStatus({
                        state: 'attention',
                        message: `Saved in ATCORA, but the Google Sheet was not updated for ${names}.`,
                        details: [err instanceof Error ? err.message : String(err)],
                    });
                    if (!arrived) break;
                }
            }
        } finally {
            running.current = false;
            qc.invalidateQueries({ queryKey: ['leave-sheet-push-queue'] });
        }
    }, [qc]);

    /** After a send from the dialog: anything that was waiting has now gone. */
    const reset = useCallback(() => {
        if (running.current) return;
        waiting.current.clear();
        setStatus({ state: 'idle' });
    }, []);

    return { status, push, reset };
}
