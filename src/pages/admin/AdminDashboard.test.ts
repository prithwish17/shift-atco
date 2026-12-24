import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import AdminDashboard from "./AdminDashboard";

const state = vi.hoisted(() => ({ loading: false, failed: false, connected: false }));
vi.mock("@/components/DashboardLayout", () => ({ DashboardLayout: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/invokeEdgeFunction", () => ({ invokeEdgeFunction: vi.fn() }));
vi.mock("@/hooks/useDashboardAccounts", () => ({
  useDashboardAccounts: () => ({ isLoading: state.loading, error: state.failed ? Error("Unavailable") : null, dataUpdatedAt: 1 }),
  loginLabel: vi.fn(),
}));
vi.mock("@/hooks/useAnalyticsWorker", () => ({
  useAnalyticsWorker: () => ({
    configured: true, needsAccess: !state.connected,
    data: state.connected ? { rows: state.failed ? [{ key: "abcdef", signal: "roster", device: "Android", time: 1, vitals: {} }] : [], posthog: { updated: 1, data: { rows: [] } }, sentry: { updated: 1, data: [] } } : undefined,
  }),
}));
vi.mock("@/hooks/useUsers", () => ({ useApproveUser: () => ({}) }));
vi.mock("@/hooks/useEmployeeSchedules", () => ({ useFetchSchedule: () => ({}) }));
vi.mock("@/hooks/useLeaveData", () => ({ useLeaveRefresh: () => ({}), useLeaveApiUrl: () => ({}) }));
vi.mock("@/hooks/useElData", () => ({ useSyncElData: () => ({}), useElApiUrl: () => ({}) }));
vi.mock("@/hooks/useTeamCodeSync", () => ({ useSyncTeamCode: () => ({}), useTeamCodeApiUrl: () => ({}) }));
vi.mock("@/hooks/useEmployeeDataSync", () => ({ useSyncEmployeeData: () => ({}), useEmployeeDataApiUrl: () => ({}) }));

it.each(["loading", "failed", "ready"])("renders monitoring when accounts are %s", status => {
  state.loading = status === "loading";
  state.failed = status === "failed";
  state.connected = !state.loading;
  const html = renderToStaticMarkup(
    createElement(StaticRouter, { location: "/admin" },
      createElement(QueryClientProvider, { client: new QueryClient() }, createElement(AdminDashboard))),
  );
  expect(html).toContain("Web Vitals");
  expect(html).toContain(state.failed ? "Unmatched account abcdef" : state.connected ? "No ATCORA activity" : "Connect with Cloudflare Access");
  expect(html).toContain("Used the app");
  expect(html).toContain("Missing from API");
  expect(html.includes("Account names and sign-ins are unavailable")).toBe(status === "failed");
});

it("offers login changes only for eligible missing or previously disabled accounts", async () => {
  const { MissingAccounts } = await import("./MissingFromApi");
  const base = { employee_id: "100", designation: null, role: null, approved: true, is_admin: false,
    last_sign_in_at: null, missing: true, login: "enabled" as const };
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(MissingAccounts, { users: [
      { ...base, id: "a", full_name: "Missing employee" },
      { ...base, id: "b", full_name: "Returned employee", login: "disabled", missing: false },
      { ...base, id: "c", full_name: "Administrator", is_admin: true },
      { ...base, id: "d", full_name: "Present employee", missing: false },
      { ...base, id: "e", full_name: "Restricted employee", login: "restricted" },
    ] })));
  expect(html).not.toContain("Present employee");
  expect(html).toContain("Back in API");
  expect(html.match(/Disable login/g)).toHaveLength(1);
  expect(html.match(/Enable login/g)).toHaveLength(1);
});
