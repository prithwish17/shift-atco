import { ArrowLeftRight, ClipboardCheck, FileText, Inbox, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { format, parseISO } from "date-fns";
import type { ReactNode } from "react";
import type { LeaveRequest } from "@/hooks/useLeaveRequests";
import type { useDutyExchanges } from "@/hooks/useDutyExchanges";
import { getLeaveTypeLabel } from "@/lib/leaveConstants";
import { Board, DonutRing, Pill } from "./Board";

type Exchange = NonNullable<ReturnType<typeof useDutyExchanges>["data"]>[number];
type Role = "supervisor" | "wso";

export function ApprovalAlert({ count }: { count: number }) {
  if (!count) return null;
  return (
    <a
      href="#approvals"
      className="flex items-center gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-medium text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200"
    >
      <Inbox className="size-4 shrink-0" />
      {count} {count === 1 ? "request needs" : "requests need"} your review
      <span className="ml-auto whitespace-nowrap text-xs">Review ↓</span>
    </a>
  );
}

export function ApprovalBoards({
  role,
  leaves,
  exchanges,
  leaveMessage,
  exchangeMessage,
}: {
  role: Role;
  leaves: LeaveRequest[];
  exchanges: Exchange[];
  leaveMessage?: string;
  exchangeMessage?: string;
}) {
  const queues = [
    {
      title: "Leave Requests",
      icon: FileText,
      path: "leaves",
      message: leaveMessage,
      items: leaves.map((r) => ({
        id: r.id,
        name: r.employee_name || "Unknown employee",
        status: r.status,
        detail: [
          getLeaveTypeLabel(r.leave_type),
          format(parseISO(r.start_date), "dd MMM") +
            (r.start_date === r.end_date ? "" : " – " + format(parseISO(r.end_date), "dd MMM")),
          r.total_days + " day" + (r.total_days === 1 ? "" : "s"),
        ].join(" · "),
      })),
    },
    {
      title: "Duty Exchanges",
      icon: ArrowLeftRight,
      path: "duty-exchange",
      message: exchangeMessage,
      items: exchanges.map((r) => ({
        id: r.id,
        name:
          (r.requesting_user?.full_name || "Unknown") + " ↔ " + (r.exchange_partner?.full_name || "Unknown"),
        status: role === "wso" ? "Pending WSO" : "Pending Supervisor",
        detail: [r.duty_date && format(parseISO(r.duty_date), "dd MMM yyyy"), r.reason]
          .filter(Boolean)
          .join(" · "),
      })),
    },
  ];
  return (
    <section
      id="approvals"
      aria-label="Pending approvals"
      className="grid scroll-mt-24 gap-4 md:grid-cols-2 md:gap-6"
    >
      {queues.map(({ title, icon: Icon, path, items, message }) => (
        <Board
          key={path}
          title={title}
          icon={<Icon />}
          to={`/${role}/${path}`}
          extra={!message && <Pill tone="slate">{items.length}</Pill>}
        >
          <div className="divide-y dark:divide-gray-800">
            {message || !items.length ? (
              <p className="py-2 text-sm text-muted-foreground">{message || "No pending requests"}</p>
            ) : (
              items.slice(0, 3).map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0 flex-auto basis-40">
                    <p className="break-words text-sm font-medium">{item.name}</p>
                    <p className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground">
                      {item.detail}
                    </p>
                  </div>
                  <Pill tone="slate">{item.status}</Pill>
                </div>
              ))
            )}
          </div>
          {items.length > 3 && (
            <p className="mt-4 text-xs font-medium text-blue-700 dark:text-blue-300">
              View all {items.length} →
            </p>
          )}
        </Board>
      ))}
    </section>
  );
}

export function AttendanceBoard({
  role,
  scheduled,
  attendance,
  loading,
}: {
  role: Role;
  scheduled: Set<string>;
  attendance?: { user_id: string; profiles?: { employee_id: string } | null }[];
  loading: boolean;
}) {
  const total = scheduled.size;
  const recorded = new Set(
    attendance?.map((a) => a.profiles?.employee_id || a.user_id).filter((id) => scheduled.has(id)),
  ).size;
  const percent = total ? Math.round((recorded / total) * 100) : 0;
  return (
    <Board icon={<ClipboardCheck />} title="Attendance" to={`/${role}/attendance`}>
      {loading || !attendance || !total ? (
        <p className="text-sm text-muted-foreground">
          {loading ? "Loading…" : !attendance ? "Unavailable" : "No scheduled staff"}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <DonutRing
            label={percent + "% recorded"}
            total={total}
            segments={[{ value: recorded, className: "stroke-blue-600 dark:stroke-blue-400" }]}
          >
            <span className="font-semibold tabular-nums">{percent}%</span>
          </DonutRing>
          <div className="text-sm font-medium">
            {recorded} of {total} recorded
            <p className="mt-1 text-xs text-muted-foreground">{total - recorded} remaining</p>
          </div>
        </div>
      )}
    </Board>
  );
}

export function Metric({
  title,
  icon: Icon,
  value,
  detail,
  to,
}: {
  title: string;
  icon: LucideIcon;
  value: ReactNode;
  detail: string;
  to: string;
}) {
  return (
    <Board compact icon={<Icon />} title={title} to={to}>
      <div className="flex min-h-14 flex-col justify-center md:min-h-24">
        <div className="text-xl font-semibold tracking-tight tabular-nums md:text-3xl">{value}</div>
        <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
      </div>
    </Board>
  );
}

export function Shortcuts({ actions }: { actions: [string, string, LucideIcon][] }) {
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {actions.map(([label, to, Icon]) => (
        <Link
          key={to}
          to={to}
          className="flex items-center gap-2 rounded-lg bg-gray-50 p-3 text-xs font-medium hover:bg-gray-100 dark:bg-gray-800 dark:hover:bg-gray-700 sm:text-sm"
        >
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          {label}
        </Link>
      ))}
    </div>
  );
}
