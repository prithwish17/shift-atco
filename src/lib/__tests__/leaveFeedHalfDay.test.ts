/** Half days in the sheet → register feed; see supabase/functions/fetch-leave-data/halfDay.ts. */
import { describe, expect, it } from "vitest";

import { alignHalfDays, isHalfDayEvent } from "../../../supabase/functions/fetch-leave-data/halfDay";

const row = (over = {}) => ({
    emp_id: "1", leave_category: "CL", source_event_type: "CASUAL_LEAVE", leave_date: "2026-04-08", duty_code: "", ...over,
});

describe("half days in the read feed", () => {
    it("recognises every way the feed may mark one", () => {
        expect(isHalfDayEvent({ type: "HALF_CASUAL_LEAVE" })).toBe(true);
        expect(isHalfDayEvent({ type: "CASUAL_LEAVE", halfDay: true })).toBe(true);
        expect(isHalfDayEvent({ type: "CASUAL_LEAVE", days: 0.5 })).toBe(true);
        expect(isHalfDayEvent({ type: "CASUAL_LEAVE", date: "2026-04-08" })).toBe(false);
        expect(isHalfDayEvent({ type: "OPE_DUTY", halfDay: true })).toBe(false);
    });

    it("lands the sheet's copy of an app half day on the app's row", () => {
        const app = row({ leave_category: "CL_2ND", source_event_type: "CL_2ND" });
        expect(alignHalfDays([row()], [app])).toEqual([app]);
    });

    it("leaves other days, people and categories alone", () => {
        const app = row({ leave_category: "CL_2ND", source_event_type: "CL_2ND" });
        const others = [row({ leave_date: "2026-04-09" }), row({ emp_id: "2" }), row({ leave_category: "OPE" })];
        expect(alignHalfDays(others, [app])).toEqual(others);
    });
});
