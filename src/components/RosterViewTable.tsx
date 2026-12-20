import { memo, useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Moon, Sun, Sunrise, X } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { ExtraDutyCombobox } from "@/components/ExtraDutyCombobox";
import "./rosterViewTable.css";
import type { RosterMatrixData } from "@/lib/rosterMatrix";

interface Props {
  data: RosterMatrixData;
  searchTerm: string;
  selectedDate: string;
  todayRequest: number;
  extraDutyCandidates?: Map<string, string[]>;
  onAddExtraDuty?: (cellKey: string, name: string) => void;
  onRemoveExtraDuty?: (cellKey: string, name: string) => void;
}

interface GridScrollMetrics {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  trackWidth: number;
}

type StickySectionKey = "AVAIL. ATCOs" | "Group 1" | "Group 2" | "Group 3" | "Group 4";
const EXTRA_DUTY_HEADER_UNIT = "EXTRA DUTY";
const SHIFT_CODES = ["M", "A", "N"] as const;
const STICKY_SECTION_ORDER: StickySectionKey[] = ["AVAIL. ATCOs", "Group 1", "Group 2", "Group 3", "Group 4"];

function getStickySectionKey(unit: string, rowType: string): StickySectionKey | null {
  if (unit === "AVAIL. ATCOs") return "AVAIL. ATCOs";
  if (rowType !== "header") return null;

  const match = unit.match(/^Group [1-4]/);
  if (!match) return null;

  return match[0] as StickySectionKey;
}

const isWeekend = (day: string) => {
  const normalizedDay = day.toLowerCase();
  return normalizedDay === "saturday" || normalizedDay === "sunday";
};

const SHIFT_ICONS = [Sunrise, Sun, Moon];

function RosterViewTable({ data, searchTerm, selectedDate, todayRequest, extraDutyCandidates, onAddExtraDuty, onRemoveExtraDuty }: Props) {
  const mobile = useIsMobile();
  const labelWidth = mobile ? 118 : 202;
  const shiftWidth = mobile ? 72 : 118;
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const theadRef = useRef<HTMLTableSectionElement>(null);
  const horizontalTrackRef = useRef<HTMLDivElement>(null);
  const stickyRowRefs = useRef<Partial<Record<StickySectionKey, HTMLTableRowElement | null>>>({});
  const [gridScrollMetrics, setGridScrollMetrics] = useState<GridScrollMetrics>({
    scrollLeft: 0,
    scrollWidth: 0,
    clientWidth: 0,
    trackWidth: 0,
  });
  const totalShiftCols = data.dates.length * 3;

  const filteredRows = useMemo(() => {
    if (!searchTerm) return data.rows;

    const normalizedTerm = searchTerm.toLowerCase();
    return data.rows.filter((row) =>
      row.rowType === "summary" ||
      row.rowType === "header" ||
      row.unit.toLowerCase().includes(normalizedTerm) ||
      row.slNo.toLowerCase().includes(normalizedTerm) ||
      row.cells.some((cell) => cell.toLowerCase().includes(normalizedTerm)),
    );
  }, [data.rows, searchTerm]);

  // Measure in layout pixels (also when zoomed). Updating offsets in CSS
  // avoids rebuilding every cell after mount or a font/viewport change.
  useLayoutEffect(() => {
    const table = tableRef.current;
    const header = theadRef.current;
    if (!table || !header) return;

    const rows = STICKY_SECTION_ORDER.map(key => stickyRowRefs.current[key]);
    const measure = () => {
      let top = header.getBoundingClientRect().height;
      const heights = rows.map(row => row?.getBoundingClientRect().height ?? 0);
      rows.forEach((row, index) => {
        row?.style.setProperty("--section-top", `${top}px`);
        top += heights[index];
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    rows.forEach(row => row && observer.observe(row));
    return () => observer.disconnect();
  }, [filteredRows]);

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

  const setGridHorizontalScroll = useCallback(
    (nextScrollLeft: number) => {
      const viewport = scrollViewportRef.current;
      if (!viewport) return;

      const maxScroll = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      const clampedScrollLeft = Math.max(0, Math.min(nextScrollLeft, maxScroll));

      viewport.scrollLeft = clampedScrollLeft;
    },
    [],
  );

  useLayoutEffect(() => {
    if (!selectedDate || !scrollViewportRef.current) return;

    const dateIdx = data.dates.findIndex((dateColumn) => dateColumn.date === selectedDate);
    if (dateIdx < 0) return;

    scrollViewportRef.current.scrollLeft = dateIdx * 3 * shiftWidth;
  }, [selectedDate, todayRequest, data.dates, shiftWidth]);

  useEffect(() => {
    updateGridScrollMetrics();
  }, [filteredRows.length, data.dates.length, updateGridScrollMetrics]);

  useEffect(() => {
    const viewport = scrollViewportRef.current;
    const track = horizontalTrackRef.current;
    const table = tableRef.current;
    if (!viewport) return;

    updateGridScrollMetrics();

    const resizeObserver = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => updateGridScrollMetrics())
      : null;

    resizeObserver?.observe(viewport);
    if (track) resizeObserver?.observe(track);
    if (table) resizeObserver?.observe(table);

    window.addEventListener("resize", updateGridScrollMetrics);

    return () => {
      window.removeEventListener("resize", updateGridScrollMetrics);
      resizeObserver?.disconnect();
    };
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

  // The scrollbar updates on every scroll event. Keep the grid independent
  // of its metrics so dragging the thumb does not reconcile thousands of cells.
  const grid = useMemo(() => (
    <table
      ref={tableRef}
      aria-label={`Daily availability for ${data.monthLabel}`}
      className="availability-grid"
      style={{ width: labelWidth + totalShiftCols * shiftWidth }}
    >
      <colgroup>
        <col style={{ width: labelWidth }} />
        <col span={totalShiftCols} style={{ width: shiftWidth }} />
      </colgroup>
      <thead ref={theadRef}>
        <tr>
          <th rowSpan={2} className="av-label">Unit / duty</th>
          {data.dates.map(day => (
            <th key={day.isoDate} colSpan={3} scope="colgroup"
              className={`av-date ${isWeekend(day.day) ? "av-weekend" : ""} ${selectedDate === day.date ? "av-selected" : ""}`}>
              {day.day} <span className="ml-1.5 font-normal opacity-80">{day.date}</span>
            </th>
          ))}
        </tr>
        <tr>
          {data.dates.map(day => day.shifts.map((shift, index) => {
            const Icon = SHIFT_ICONS[index];
            return (
              <th key={day.isoDate + shift} scope="col">
                <div className="flex items-center justify-center gap-1.5">
                  {!mobile && <Icon aria-hidden className={["text-teal-500", "text-amber-500", "text-indigo-400"][index]} size={14} />}
                  {shift}
                </div>
                <div className="mt-0.5 text-[11px] font-medium text-muted-foreground">Team {day.shiftCodes[index]}</div>
              </th>
            );
          }))}
        </tr>
      </thead>
      <tbody>
        {filteredRows.map((row, rowIndex) => {
          const isSummaryNum = row.rowType === "summary";
          const rowKey = `${row.rowType}-${row.slNo || "blank"}-${row.unit}-${rowIndex}`;
          const stickySectionKey = getStickySectionKey(row.unit, row.rowType);
          const [label, minimum] = row.unit.split("  (");
          return (
            <tr
              key={rowKey}
              ref={stickySectionKey ? (node) => {
                stickyRowRefs.current[stickySectionKey] = node;
              } : undefined}
              data-pinned={stickySectionKey || undefined}
              data-kind={row.rowType}
            >
              <th scope="row" className="av-label">
                {row.slNo && <span className="mr-3 inline-block w-6 font-mono text-muted-foreground">{row.slNo}</span>}
                {label}
                {minimum && <span className="block text-[11px] font-normal text-muted-foreground">{minimum.slice(0, -1)}</span>}
              </th>
              {row.cells.map((cell, cellIndex) => {
                const dateIdx = Math.floor(cellIndex / 3);
                const shiftIdx = cellIndex % 3;
                const value = cell.trim();
                const isNum = /^\d+$/.test(value);
                const isLeave = ["L", "Ex", "CO", "T", "Tr", "N", "NO", "SUN", "SAT", "G"].includes(value);
                const isHeaderRow = row.rowType === "header";
                const isSingleName = !isSummaryNum && !isHeaderRow && !isLeave && !isNum && !!value;
                const colorOverride = row.cellColors?.[cellIndex] ?? "";

                // Determine cell content based on row type
                const isExtraDutyHeader = row.rowType === "header" && row.unit === EXTRA_DUTY_HEADER_UNIT;
                const isExtraRow = row.rowType === "extra";
                const cellKey = (isExtraDutyHeader || isExtraRow) ? `${data.dates[dateIdx].isoDate}::${SHIFT_CODES[shiftIdx]}` : "";

                let cellContent: React.ReactNode;
                if (isExtraDutyHeader && onAddExtraDuty) {
                  const candidates = extraDutyCandidates?.get(cellKey) ?? [];
                  cellContent = (
                    <ExtraDutyCombobox
                      cellKey={cellKey}
                      candidates={candidates}
                      onAdd={onAddExtraDuty}
                    />
                  );
                } else if (isExtraRow && value && onRemoveExtraDuty) {
                  cellContent = (
                    <div className={isSingleName ? "flex items-start justify-between gap-0.5 whitespace-normal break-words leading-normal" : undefined}>
                      <span>{value}</span>
                      <button
                        type="button"
                        title={`Remove ${value}`}
                        onClick={() => onRemoveExtraDuty(cellKey, value)}
                        className="ml-0.5 flex-shrink-0 rounded text-orange-400 opacity-60 transition hover:opacity-100 dark:text-orange-300"
                      >
                        <X size={10} />
                      </button>
                    </div>
                  );
                } else {
                  cellContent = colorOverride
                    ? <span className={`inline-block min-w-9 rounded-md px-2 py-0.5 ${colorOverride}`}>{value}</span>
                    : value;
                }

                return (
                  <td
                    key={cellIndex}
                    className={isLeave ? "font-semibold italic text-rose-500" : isSingleName ? "text-left" : undefined}
                    title={value}
                  >
                    {cellContent}
                  </td>
                );
              })}
              {row.cells.length < totalShiftCols &&
                Array.from({ length: totalShiftCols - row.cells.length }).map((_, padIndex) => (
                  <td
                    key={`pad-${row.slNo}-${padIndex}`}
                  />
                ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  ), [data, filteredRows, mobile, labelWidth, shiftWidth, totalShiftCols, selectedDate, extraDutyCandidates, onAddExtraDuty, onRemoveExtraDuty]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background shadow-sm">
      <div
        id="live-roster-distribution-grid"
        ref={scrollViewportRef}
        onScroll={updateGridScrollMetrics}
        className="custom-scrollbar min-h-0 flex-1 overflow-auto"
      >
        {grid}
      </div>
      <div className="border-t bg-background px-3 py-1">
        <div
          ref={horizontalTrackRef}
          onPointerDown={handleHorizontalTrackPointerDown}
          className="relative h-5 touch-none before:absolute before:inset-x-0 before:top-2 before:h-1 before:rounded-full before:bg-muted"
        >
          <div
            role="scrollbar"
            aria-label="Live roster horizontal scroll"
            aria-controls="live-roster-distribution-grid"
            aria-orientation="horizontal"
            aria-valuemin={0}
            aria-valuemax={Math.round(horizontalMaxScroll)}
            aria-valuenow={Math.round(gridScrollMetrics.scrollLeft)}
            aria-disabled={horizontalMaxScroll <= 0}
            tabIndex={horizontalMaxScroll > 0 ? 0 : -1}
            onKeyDown={handleHorizontalScrollbarKeyDown}
            onPointerDown={handleHorizontalThumbPointerDown}
            className="absolute top-1 h-3 cursor-grab touch-none rounded-full bg-slate-400 hover:bg-teal-600 focus-visible:ring-2 dark:bg-slate-500"
            style={{
              width: `${renderedThumbWidth}px`,
              transform: `translateX(${thumbLeft}px)`,
            }}
          />
        </div>
      </div>
    </div>
  );
}

export default memo(RosterViewTable);
