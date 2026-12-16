import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));

import { sliceDateRange } from '../sarc.repository';

describe('sliceDateRange', () => {
    it('covers every day of a two-month period exactly once', () => {
        const slices = sliceDateRange('2026-10-01', '2026-11-30', 7);
        const days = new Set<string>();
        for (const { start, end } of slices) {
            for (let d = new Date(`${start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`); d = new Date(d.getTime() + 86_400_000)) {
                const key = d.toISOString().slice(0, 10);
                expect(days.has(key)).toBe(false);
                days.add(key);
            }
        }
        expect(days.size).toBe(61);
        expect(slices[0]).toEqual({ start: '2026-10-01', end: '2026-10-07' });
        expect(slices.at(-1)).toEqual({ start: '2026-11-26', end: '2026-11-30' });
    });

    it('returns one slice for a short range and none for an inverted one', () => {
        expect(sliceDateRange('2026-12-01', '2026-12-03', 7)).toEqual([
            { start: '2026-12-01', end: '2026-12-03' },
        ]);
        expect(sliceDateRange('2026-12-05', '2026-12-01', 7)).toEqual([]);
    });
});
