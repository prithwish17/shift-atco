import { describe, expect, it } from "vitest";

import { matchesPath, navByRole } from "@/lib/navConfig";

describe("matchesPath", () => {
  it("lights Live Board only in display mode, and Shift Roster on the plain page", () => {
    expect(matchesPath("/supervisor/roster", "/supervisor/roster?display=1", false, "")).toBe(false);
    expect(matchesPath("/supervisor/roster", "/supervisor/roster?display=1", false, "?display=1")).toBe(true);
    expect(matchesPath("/supervisor/roster", "/supervisor/roster", false, "")).toBe(true);
  });

  it("still ignores ?portal=, which only picks the shell", () => {
    expect(matchesPath("/night-allocation", "/night-allocation?portal=wso", false, "")).toBe(true);
    expect(matchesPath("/night-allocation", "/night-allocation?portal=wso", false, "?portal=employee")).toBe(true);
  });

  it("keeps prefix and exact matching as before", () => {
    expect(matchesPath("/supervisor/attendance/x", "/supervisor/attendance")).toBe(true);
    expect(matchesPath("/supervisor/attendance/x", "/supervisor/attendance", true)).toBe(false);
  });
});

describe("Live Board menu entry", () => {
  it.each(["supervisor", "wso", "employee"])("is in the %s menu, right after Shift Roster", (role) => {
    const items = navByRole[role].flatMap((group) => group.items);
    const index = items.findIndex((item) => item.title === "Live Board");
    expect(index).toBeGreaterThan(0);
    expect(items[index].url).toBe(`/${role}/roster?display=1`);
    expect(items[index - 1].title).toBe("Shift Roster");
  });
});
