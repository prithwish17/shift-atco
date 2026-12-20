import type React from "react";
import { ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";

const PILL_TONES = {
  green: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400",
  amber: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400",
  red: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
  blue: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400",
  yellow: "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400",
  orange: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400",
  lime: "bg-lime-100 text-lime-700 dark:bg-lime-900/30 dark:text-lime-400",
  slate: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
} as const;

type PillTone = keyof typeof PILL_TONES;

/** The dashboard's small rounded status pill. */
export function Pill({ tone, children }: { tone: PillTone; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium",
        PILL_TONES[tone],
      )}
    >
      {children}
    </span>
  );
}

/**
 * One dashboard board: the app's white rounded card with a small icon header.
 * With `to`, the whole board is a link to its page.  Every board shares this
 * shell so their padding, header and type sizes stay identical, mobile and up.
 */
export function Board({
  title,
  subtitle,
  icon,
  iconClass = "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  to,
  compact,
  className,
  extra,
  children,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  icon: React.ReactNode;
  iconClass?: string;
  to?: string;
  compact?: boolean;
  className?: string;
  extra?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const body = (
    <div
      className={cn(
        "h-full rounded-xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-900 md:p-5",
        className,
        compact && "p-3",
        to &&
          "transition-all duration-200 group-hover:border-gray-300 group-hover:shadow-md dark:group-hover:border-gray-600",
      )}
    >
      <div className={cn("flex items-center justify-between gap-3", children ? "mb-3 md:mb-4" : "")}>
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            data-board-icon=""
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-full [&_svg]:size-4",
              compact && "hidden sm:flex",
              iconClass,
            )}
          >
            {icon}
          </div>
          <div className="min-w-0">
            <h2
              className={cn(
                "text-sm font-semibold text-gray-900 dark:text-gray-100 md:text-base",
                compact ? "text-xs break-words" : "truncate",
              )}
            >
              {title}
            </h2>
            {subtitle ? (
              <p className={cn("truncate text-[11px] md:text-xs", "text-gray-500 dark:text-gray-400")}>
                {subtitle}
              </p>
            ) : null}
          </div>
        </div>
        <div className={cn("flex shrink-0 items-center gap-1.5", compact && "hidden lg:flex")}>
          {extra}
          {to ? (
            <ChevronRight className="size-4 text-gray-400 transition-transform group-hover:translate-x-0.5 dark:text-gray-500" />
          ) : null}
        </div>
      </div>
      {children}
    </div>
  );

  if (!to) return body;
  return (
    <Link
      to={to}
      className="group block h-full rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-950"
    >
      {body}
    </Link>
  );
}

/**
 * A donut ring: coloured segments laid end to end over a grey track, with the
 * figure in the middle.  The circle's circumference is 100, so a segment's
 * dash length is simply its share of the total in percent.
 */
export function DonutRing({
  total,
  segments,
  label,
  children,
}: {
  total: number;
  segments: { value: number; className: string }[];
  label: string;
  children: React.ReactNode;
}) {
  let offset = 0;
  return (
    <div className="relative size-[72px] md:size-24" role="img" aria-label={label}>
      <svg viewBox="0 0 36 36" className="size-full -rotate-90">
        <circle
          cx="18"
          cy="18"
          r="15.915"
          fill="none"
          strokeWidth="3.5"
          className="stroke-gray-100 dark:stroke-gray-800"
        />
        {total > 0 &&
          segments.map((segment, index) => {
            const share = Math.max(0, Math.min(100, (segment.value / total) * 100));
            const circle =
              share > 0 ? (
                <circle
                  key={index}
                  cx="18"
                  cy="18"
                  r="15.915"
                  fill="none"
                  strokeWidth="3.5"
                  strokeLinecap={share >= 100 ? "butt" : "round"}
                  strokeDasharray={`${share} ${100 - share}`}
                  strokeDashoffset={-offset}
                  className={cn("transition-[stroke-dasharray] duration-500", segment.className)}
                />
              ) : null;
            offset += share;
            return circle;
          })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}
