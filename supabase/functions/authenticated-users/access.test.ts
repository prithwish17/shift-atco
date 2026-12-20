import { expect, it } from "vitest";
import { loginDecision } from "./access";

const request = { disabled: true, missing: true, banned: false, managed: false, admin: false };

it("allows disabling missing employees and retrying without toggling", () => {
  expect(loginDecision(request)).toBe("update");
  expect(loginDecision({ ...request, banned: true, managed: true })).toBe("unchanged");
});

it("rejects stale missing entries but allows restoring a returning account", () => {
  expect(loginDecision({ ...request, missing: false })).toMatch(/no longer missing/);
  expect(loginDecision({ ...request, disabled: false, missing: false, banned: true, managed: true })).toBe("update");
});

it("protects admins and unrelated bans", () => {
  expect(loginDecision({ ...request, admin: true })).toMatch(/protected/);
  for (const disabled of [true, false]) {
    expect(loginDecision({ ...request, disabled, banned: true })).toMatch(/outside/);
  }
});
