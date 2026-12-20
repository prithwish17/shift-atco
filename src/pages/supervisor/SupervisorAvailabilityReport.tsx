import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { addMonths, format, parseISO } from "date-fns";
import { ChevronLeft, ChevronRight, Moon, Sunrise, Sun, Table2 } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { DashboardLayout } from "@/components/DashboardLayout";
import { Button } from "@/components/ui/button";
import { availabilityReportQuery } from "@/data-access/availabilityReport";
import { useDashboardDate } from "@/hooks/useDashboardDate";
import { SUPERVISOR_TOOLBAR_ICON_BUTTON } from "@/lib/supervisorTableTheme";
import {
  getSufficiencyColor,
  RATING_GROUPS,
  TOTAL_SHIFT_REQUIREMENTS,
  type AvailabilityReportRow,
} from "@/lib/supervisorAvailability";
import "@/components/rosterViewTable.css";
import "./availabilityReport.css";

const shifts = [
  { code: "M", name: "Morning", Icon: Sunrise, color: "text-teal-400" },
  { code: "A", name: "Afternoon", Icon: Sun, color: "text-amber-400" },
  { code: "N", name: "Night", Icon: Moon, color: "text-indigo-400" },
] as const;
const groups = Object.values(RATING_GROUPS);

function Count({ value, minimum, tone }: { value: number; minimum: number; tone?: string }) {
  return (
    <td title={`${value} available, ${minimum} required`}>
      <span className={`inline-block min-w-8 rounded-md px-1.5 py-0.5 font-semibold ${tone ?? getSufficiencyColor(value, minimum)}`}>
        {value}
      </span>
    </td>
  );
}

// Keep the table independent of the horizontal scrollbar's position.
const ReportTable = memo(function ReportTable({ rows, today }: { rows: AvailabilityReportRow[]; today: string }) {
  return (
    <table className="availability-grid availability-report" aria-label="Monthly availability and staffing requirements">
      <colgroup>
        <col className="date-column" />
        <col span={6} className="summary-column" />
        <col span={21} />
      </colgroup>
      <thead>
        <tr>
          <th rowSpan={2} scope="col" className="av-label">Date</th>
          <th colSpan={3} scope="colgroup">Availability</th>
          <th colSpan={3} scope="colgroup" title="Available minus required staffing">Net vs required</th>
          {shifts.map(({ code, name, Icon, color }) => (
            <th key={code} colSpan={7} scope="colgroup">
              <span className="flex items-center justify-center gap-2">
                <Icon size={15} className={color} aria-hidden />{name} coverage
              </span>
            </th>
          ))}
        </tr>
        <tr>
          {["Availability", "Net"].map(section => shifts.map(({ code, name }) => (
            <th key={section + code} scope="col" title={`${name} · ${TOTAL_SHIFT_REQUIREMENTS[code]} required`}>{code}</th>
          )))}
          {shifts.map(({ code }) => (
            <Fragment key={code}>
              <th scope="col">Team</th>
              {groups.map(group => <th key={group.label} scope="col">{group.shortLabel}</th>)}
              <th scope="col">Total</th>
            </Fragment>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <tr key={row.isoDate} aria-current={row.isoDate === today ? "date" : undefined}>
            <th scope="row" className="av-label">
              <time dateTime={row.isoDate}>{row.dateLabel}</time>
              <span className={`report-day ${/^(sat|sun)$/i.test(row.dayLabel) ? "text-indigo-600 dark:text-indigo-300" : "text-muted-foreground"}`}>
                {row.dayLabel}
              </span>
            </th>
            {shifts.map(({ code }) => (
              <Count key={code} value={row.availability[code]} minimum={TOTAL_SHIFT_REQUIREMENTS[code]} />
            ))}
            {shifts.map(({ code }) => {
              const net = row.net[code];
              return (
                <td key={code} className={`font-semibold ${net < 0 ? "text-rose-700 dark:text-rose-300" : net > 0 ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}`}>
                  {net > 0 ? "+" : ""}{net}
                </td>
              );
            })}
            {shifts.map(({ code }) => {
              const shift = row.shifts[code];
              return (
                <Fragment key={code}>
                  <td className="font-bold">{shift.teamCode}</td>
                  {shift.groups.map(group => (
                    <Count key={group.group} value={group.available} minimum={group.required} tone={group.colorClass} />
                  ))}
                  <Count value={shift.totalAvailable} minimum={shift.totalRequired} />
                </Fragment>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
});

export default function SupervisorAvailabilityReport() {
  const client = useQueryClient();
  const today = useDashboardDate();
  const [monthOffset, setMonthOffset] = useState(0);
  const [todayRequest, setTodayRequest] = useState(0);
  const month = addMonths(parseISO(today), monthOffset);
  const monthLabel = format(month, "MMMM yyyy");
  const { data, isLoading, isError, refetch } = useQuery(availabilityReportQuery(client, format(month, "yyyy-MM")));

  return (
    <DashboardLayout role="supervisor">
      <div className="flex h-[calc(100dvh-7rem)] min-h-[520px] flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-slate-950 dark:text-white">Availability Report</h1>
          <Button asChild className="h-9 rounded-lg bg-teal-700 px-3 text-xs text-white shadow-sm hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-700">
            <Link to="/supervisor/roster-view"><Table2 className="mr-2 size-4" />Daily chart</Link>
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-9 items-center rounded-lg border bg-background px-1 shadow-sm">
            <button className={SUPERVISOR_TOOLBAR_ICON_BUTTON} aria-label="Previous month" onClick={() => setMonthOffset(offset => offset - 1)}>
              <ChevronLeft size={14} />
            </button>
            <div aria-live="polite" className="w-32 text-center text-sm font-semibold">{monthLabel}</div>
            <button className={SUPERVISOR_TOOLBAR_ICON_BUTTON} aria-label="Next month" onClick={() => setMonthOffset(offset => offset + 1)}>
              <ChevronRight size={14} />
            </button>
          </div>
          <Button
            variant="outline"
            className="h-9 rounded-lg border-teal-200 bg-teal-50 px-4 text-xs font-semibold text-teal-800 hover:bg-teal-100 hover:text-teal-900 dark:border-teal-800 dark:bg-teal-950 dark:text-teal-200 dark:hover:bg-teal-900"
            onClick={() => { setMonthOffset(0); setTodayRequest(request => request + 1); }}
          >
            Today
          </Button>
          <div className="flex gap-3 text-xs text-muted-foreground sm:ml-auto">
            {[
              ["Below minimum", "bg-rose-400"],
              ["At minimum", "bg-amber-400"],
              ["Above minimum", "bg-emerald-500"],
            ].map(([label, color]) => (
              <span key={label} className="flex items-center gap-1.5">
                <span className={`size-2 rounded-full ${color}`} />{label}
              </span>
            ))}
          </div>
        </div>
        {isError ? (
          <div role="alert" className="grid flex-1 place-content-center justify-items-center gap-4 rounded-xl border bg-background">
            Unable to load the report for {monthLabel}.
            <Button variant="outline" onClick={() => void refetch()}>Retry</Button>
          </div>
        ) : isLoading ? (
          <div role="status" className="flex-1 overflow-hidden rounded-xl border bg-background">
            <div className="flex h-16 items-center gap-3 bg-slate-900 px-5 text-sm text-white">
              <Table2 className="size-4 motion-safe:animate-pulse" /> Loading availability…
            </div>
            {Array.from({ length: 14 }, (_, index) => (
              <div key={index} className="flex h-9 items-center gap-8 border-b px-4 motion-safe:animate-pulse">
                <div className="h-2 w-32 rounded bg-muted" />
                <div className="h-2 flex-1 rounded bg-muted" />
              </div>
            ))}
          </div>
        ) : data?.length ? (
          <ReportGrid key={monthLabel} rows={data} today={today} todayRequest={todayRequest} />
        ) : (
          <p className="rounded-xl border p-6 text-center">No report available for {monthLabel}.</p>
        )}
      </div>
    </DashboardLayout>
  );
}

function ReportGrid({ rows, today, todayRequest }: { rows: AvailabilityReportRow[]; today: string; todayRequest: number }) {
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const horizontalTrackRef = useRef<HTMLDivElement>(null);
  const [gridScrollMetrics, setGridScrollMetrics] = useState({
    scrollLeft: 0, scrollWidth: 0, clientWidth: 0, trackWidth: 0,
  });

  useLayoutEffect(() => {
    const viewport = scrollViewportRef.current;
    const row = viewport?.querySelector<HTMLTableRowElement>('tr[aria-current="date"]');
    if (viewport && row) {
      viewport.scrollTop = row.offsetTop - (viewport.querySelector("thead")?.offsetHeight ?? 0);
    }
  }, [today, todayRequest]);

  const updateGridScrollMetrics = useCallback(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    const next = {
      scrollLeft: viewport.scrollLeft,
      scrollWidth: viewport.scrollWidth,
      clientWidth: viewport.clientWidth,
      trackWidth: horizontalTrackRef.current?.clientWidth || 0,
    };
    setGridScrollMetrics(previous =>
      previous.scrollLeft === next.scrollLeft && previous.scrollWidth === next.scrollWidth &&
      previous.clientWidth === next.clientWidth && previous.trackWidth === next.trackWidth
        ? previous : next,
    );
  }, []);

  const setGridHorizontalScroll = useCallback((nextScrollLeft: number) => {
    if (scrollViewportRef.current) scrollViewportRef.current.scrollLeft = nextScrollLeft;
  }, []);

  useEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    updateGridScrollMetrics();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateGridScrollMetrics);
    observer.observe(viewport);
    if (horizontalTrackRef.current) observer.observe(horizontalTrackRef.current);
    return () => observer.disconnect();
  }, [updateGridScrollMetrics]);

  const horizontalMaxScroll = Math.max(0, gridScrollMetrics.scrollWidth - gridScrollMetrics.clientWidth);
  const rawThumbWidth =
    horizontalMaxScroll <= 0 || gridScrollMetrics.trackWidth <= 0
      ? gridScrollMetrics.trackWidth
      : (gridScrollMetrics.clientWidth / gridScrollMetrics.scrollWidth) * gridScrollMetrics.trackWidth;
  const thumbWidth =
    gridScrollMetrics.trackWidth > 0
      ? Math.min(gridScrollMetrics.trackWidth, Math.max(96, rawThumbWidth))
      : 0;
  const renderedThumbWidth =
    gridScrollMetrics.trackWidth > 0
      ? Math.max(Math.min(thumbWidth || gridScrollMetrics.trackWidth, gridScrollMetrics.trackWidth), Math.min(56, gridScrollMetrics.trackWidth))
      : 0;
  const thumbTravel = Math.max(0, gridScrollMetrics.trackWidth - renderedThumbWidth);
  const thumbLeft =
    horizontalMaxScroll > 0 && thumbTravel > 0
      ? (gridScrollMetrics.scrollLeft / horizontalMaxScroll) * thumbTravel
      : 0;

  const handleHorizontalTrackPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget || horizontalMaxScroll <= 0) return;

      const track = horizontalTrackRef.current;
      if (!track) return;

      const rect = track.getBoundingClientRect();
      const clickX = event.clientX - rect.left;
      const nextThumbLeft = Math.max(0, Math.min(clickX - renderedThumbWidth / 2, thumbTravel));
      const nextScrollLeft = thumbTravel > 0 ? (nextThumbLeft / thumbTravel) * horizontalMaxScroll : 0;

      setGridHorizontalScroll(nextScrollLeft);
    },
    [horizontalMaxScroll, renderedThumbWidth, setGridHorizontalScroll, thumbTravel],
  );

  const handleHorizontalThumbPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();

      if (horizontalMaxScroll <= 0 || thumbTravel <= 0) return;

      const startX = event.clientX;
      const startScrollLeft = scrollViewportRef.current?.scrollLeft || 0;

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const deltaX = moveEvent.clientX - startX;
        const deltaScroll = (deltaX / thumbTravel) * horizontalMaxScroll;
        setGridHorizontalScroll(startScrollLeft + deltaScroll);
      };

      const handlePointerUp = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerUp);
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
      };

      document.body.style.userSelect = "none";
      document.body.style.cursor = "grabbing";
      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerUp);
    },
    [horizontalMaxScroll, setGridHorizontalScroll, thumbTravel],
  );

  const handleHorizontalScrollbarKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (horizontalMaxScroll <= 0) return;

      const step = Math.max(120, Math.round(gridScrollMetrics.clientWidth * 0.15));

      switch (event.key) {
        case "ArrowLeft":
          event.preventDefault();
          setGridHorizontalScroll(gridScrollMetrics.scrollLeft - step);
          break;
        case "ArrowRight":
          event.preventDefault();
          setGridHorizontalScroll(gridScrollMetrics.scrollLeft + step);
          break;
        case "PageUp":
          event.preventDefault();
          setGridHorizontalScroll(gridScrollMetrics.scrollLeft - gridScrollMetrics.clientWidth);
          break;
        case "PageDown":
          event.preventDefault();
          setGridHorizontalScroll(gridScrollMetrics.scrollLeft + gridScrollMetrics.clientWidth);
          break;
        case "Home":
          event.preventDefault();
          setGridHorizontalScroll(0);
          break;
        case "End":
          event.preventDefault();
          setGridHorizontalScroll(horizontalMaxScroll);
          break;
        default:
          break;
      }
    },
    [gridScrollMetrics.clientWidth, gridScrollMetrics.scrollLeft, horizontalMaxScroll, setGridHorizontalScroll],
  );

  function jumpToSection(index: number) {
    const header = scrollViewportRef.current?.querySelector("thead")?.rows[0];
    if (!header) return;
    setGridHorizontalScroll(header.cells[index].offsetLeft - header.cells[0].offsetWidth);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1 text-slate-700 dark:text-slate-200" role="group" aria-label="Jump to section">
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => jumpToSection(1)}>Overview</Button>
          {shifts.map(({ code, name, Icon, color }, index) => (
            <Button key={code} variant="ghost" size="sm" className="h-7 gap-1 px-1.5 text-xs" onClick={() => jumpToSection(index + 3)}>
              <Icon size={14} className={color} />{name}
            </Button>
          ))}
        </div>
        <span className="hidden pr-2 text-xs text-muted-foreground md:block">Net = available ATCOs − required staffing</span>
      </div>
      <div id="availability-report-grid" ref={scrollViewportRef} onScroll={updateGridScrollMetrics} className="custom-scrollbar min-h-0 flex-1 overflow-auto">
        <ReportTable rows={rows} today={today} />
      </div>
      <div className="border-t bg-background px-3 py-1">
        <div
          ref={horizontalTrackRef}
          onPointerDown={handleHorizontalTrackPointerDown}
          className="relative h-5 touch-none before:absolute before:inset-x-0 before:top-2 before:h-1 before:rounded-full before:bg-muted"
        >
          <div
            role="scrollbar"
            aria-label="Availability report horizontal scroll"
            aria-controls="availability-report-grid"
            aria-orientation="horizontal"
            aria-valuemin={0}
            aria-valuemax={Math.round(horizontalMaxScroll)}
            aria-valuenow={Math.round(gridScrollMetrics.scrollLeft)}
            aria-disabled={horizontalMaxScroll <= 0}
            tabIndex={horizontalMaxScroll > 0 ? 0 : -1}
            onKeyDown={handleHorizontalScrollbarKeyDown}
            onPointerDown={handleHorizontalThumbPointerDown}
            className="absolute top-1 h-3 cursor-grab touch-none rounded-full bg-slate-400 hover:bg-teal-600 focus-visible:ring-2 dark:bg-slate-500"
            style={{ width: renderedThumbWidth, transform: `translateX(${thumbLeft}px)` }}
          />
        </div>
      </div>
    </div>
  );
}
