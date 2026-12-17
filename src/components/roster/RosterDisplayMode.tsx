import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { format } from "date-fns";
import {
  ChevronLeft,
  ChevronRight,
  Hourglass,
  Maximize2,
  Minimize2,
  Moon,
  Radio,
  Sun,
  Sunset,
  Users,
  X,
} from "lucide-react";

import RosterGrid from "@/components/roster/RosterGrid";
import RosterComingSoon from "@/components/roster/RosterComingSoon";
import RosterStatusBoxes from "@/components/roster/RosterStatusBoxes";
import { buildStatusBoxes } from "@/lib/rosterStatus";
import type { RosterGridModel } from "@/lib/rosterGrid";
import { SHIFT_SLOTS, type ShiftCode, type ShiftRosterGroup, type ShiftRosterMember } from "@/lib/shiftRoster";
import { cn } from "@/lib/utils";

import "./rosterDisplay.css";

/**
 * RosterDisplayMode — the shift roster for a wall monitor.
 *
 * It takes the whole window and scales the roster to fit it exactly, whatever
 * the screen: a resize, a different monitor or going full screen refits it.
 * Nothing scrolls, so every name stays on screen.
 *
 * The fit is a search over scale: for a candidate scale `s` the roster is laid
 * out at `width / s` and measured.  A larger scale means a narrower layout,
 * which can only get taller, so "does it fit at s?" flips once and a binary
 * search finds the largest scale that fits both ways.
 *
 * Fed by ShiftRosterView, so it shows the same date, shift and data, and the
 * employee portal's publication rules still apply.
 */

const MIN_SCALE = 0.15;
const MAX_SCALE = 4;
type DisplayTheme = "light" | "dark";
const THEME_KEY = "roster-display-theme";
interface Layout {
  /** Units and tower side by side, or tower under the units. */
  main: "row" | "stack";
  /** Units lane's share of the main zone's width against tower's 1 (row). */
  tower: number;
  /** Extras in a column to the right, or a strip along the bottom. */
  extra: "side" | "bottom";
  /** Main zone's share of the width against the extras' 1 (side). */
  share: number;
}

/** How far the main zone may be zoomed past the extras. */
const MAX_MAIN_ZOOM = 4;
/** Least space between side-by-side zones, in stage pixels. */
const ZONE_GAP = 12;
/**
 * The extras are never drawn smaller than this fraction of the screen's
 * shorter side per name (about 11px on a 1080p screen, 22px on 4K), so they
 * stay readable from the room while giving the main zone every bit of room
 * they can.
 */
const EXTRA_MIN_FONT_PER_HEIGHT = 1 / 80;
/** The extras' name size before scaling (`.rd-status-name`). */
const EXTRA_BASE_FONT = 15;

/**
 * Every arrangement the fit tries.  The one that draws the main zone (units
 * and tower) largest wins, so a wide TV, a 4:3 screen and a portrait screen
 * each get their own best orientation.
 */
function buildLayouts(hasTower: boolean, hasExtras: boolean): Layout[] {
  const mains: Pick<Layout, "main" | "tower">[] = hasTower
    ? [
        { main: "row", tower: 1.1 },
        { main: "row", tower: 1.3 },
        { main: "row", tower: 1.7 },
        { main: "row", tower: 2.3 },
        { main: "stack", tower: 1 },
      ]
    : [{ main: "stack", tower: 1 }];
  const extras: Pick<Layout, "extra" | "share">[] = hasExtras
    ? [
        { extra: "bottom", share: 1 },
        { extra: "side", share: 2.5 },
        { extra: "side", share: 3.5 },
        { extra: "side", share: 5 },
        { extra: "side", share: 7 },
      ]
    : [{ extra: "bottom", share: 1 }];
  return mains.flatMap((m) => extras.map((e) => ({ ...m, ...e })));
}

/** Controls fade out after this long without the mouse moving. */
const IDLE_MS = 3500;
/**
 * After someone browses to another day or shift, the screen goes back to the
 * live shift once it has been left alone this long.
 */
const RETURN_TO_LIVE_MS = 2 * 60_000;
/** A wall screen is left open all day, so the roster is re-read on its own. */
const REFRESH_MS = 5 * 60_000;

type Slot = (typeof SHIFT_SLOTS)[number];

interface Props {
  date: Date;
  slot: Slot;
  shiftTeams: Record<ShiftCode, string[]>;
  isLive: (code: ShiftCode) => boolean;
  followLive: boolean;
  onFollowLive: (on: boolean) => void;
  onShift: (code: ShiftCode) => void;
  onShiftDay: (days: number) => void;
  onRefresh: () => void;
  onClose: () => void;
  gridModel: RosterGridModel | null;
  group: ShiftRosterGroup | null;
  /** Set when the date is not published (employee portal). */
  unpublishedMessage: string | null;
  offDuty: { nightOffTeams: string[]; clearOffTeams: string[] };
  totalMembers: number | null;
  derivedFromSchedules: boolean;
  isFetching: boolean;
}

function ShiftGlyph({ code, className }: { code: ShiftCode; className?: string }) {
  const Icon = code === "M" ? Sun : code === "A" ? Sunset : Moon;
  return <Icon className={className} aria-hidden />;
}

function formatWindow(window: string) {
  return window.replace(/(\d{2})(\d{2})/g, "$1:$2").replace(/\s*–\s*/, " – ");
}

/** Fits `content` inside `box`; see the component comment for how. */
function useFitToBox(boxRef: RefObject<HTMLDivElement>, contentRef: RefObject<HTMLDivElement>, deps: unknown[]) {
  const [ready, setReady] = useState(false);

  const fit = useCallback(() => {
    const box = boxRef.current;
    const el = contentRef.current;
    if (!box || !el) return;
    // A pixel of slack keeps the outer border off the clipping edge after
    // sub-pixel rounding.
    const W = box.clientWidth - 2;
    const H = box.clientHeight - 2;
    if (W < 40 || H < 40) return;

    // Measured with the transform off, so rects are in the stage's own
    // pixels.  Rects (not scrollHeight alone) are used because the main lane
    // is zoomed, and a zoomed box's overflow is not always in scrollHeight.
    el.style.transform = "none";
    const lanes = Array.from(el.querySelectorAll<HTMLElement>(".rd-lane, .rd-extra")).map((lane) => ({
      lane,
      // Down to what is inside each cell: a name or tag running past its
      // cell is drawn outside the table's own rect.
      blocks: Array.from(lane.querySelectorAll<HTMLElement>("table, td *, th *, .rd-status, .rd-status-item")),
    }));
    // Cells and boxes that could cut a name off or let it run into the next
    // column; any of them overflowing means the layout does not fit.
    const cells = Array.from(el.querySelectorAll<HTMLElement>("th, td, .rd-status"));
    const measure = (scale: number) => {
      const width = W / scale;
      el.style.width = `${width}px`;
      const stage = el.getBoundingClientRect();
      let h = el.scrollHeight;
      let w = Math.max(width, el.scrollWidth);
      // Each zone's real extent: its own box plus anything drawn past it.
      // Rects, because a zoomed zone does not report its overflow in
      // scrollWidth.  Two zones touching means something would be drawn over
      // something else, so the arrangement does not fit.
      const extents = lanes.map(({ lane, blocks }) => {
        const r = lane.getBoundingClientRect();
        let { left, right, top, bottom } = r;
        for (const block of blocks) {
          const b = block.getBoundingClientRect();
          // `display: contents` wrappers and <wbr> have no box (a 0×0 rect
          // at the page origin).
          if (!b.width && !b.height) continue;
          left = Math.min(left, b.left);
          right = Math.max(right, b.right);
          top = Math.min(top, b.top);
          bottom = Math.max(bottom, b.bottom);
        }
        return { left, right, top, bottom };
      });
      for (const e of extents) {
        h = Math.max(h, e.bottom - stage.top);
        w = Math.max(w, e.right - stage.left);
        if (e.left < stage.left - 1) w = Infinity;
      }
      for (let a = 0; a < extents.length; a += 1) {
        for (let b = a + 1; b < extents.length; b += 1) {
          const p = extents[a];
          const q = extents[b];
          // Zones need clear air between them, not just to avoid touching.
          if (p.left < q.right + ZONE_GAP && q.left < p.right + ZONE_GAP && p.top < q.bottom - 1 && q.top < p.bottom - 1) {
            w = Infinity;
          }
        }
      }
      return { w, h };
    };
    const fits = (scale: number) => {
      const m = measure(scale);
      return m.w * scale <= W + 0.5 && m.h * scale <= H + 0.5;
    };

    const setMainZoom = (zoom: number) => el.style.setProperty("--rd-main-zoom", String(zoom));

    /** Largest zoom of the main zone that still fits at `scale` (0: none). */
    const largestMainZoom = (scale: number) => {
      const fitsAt = (zoom: number) => {
        setMainZoom(zoom);
        return fits(scale);
      };
      if (!fitsAt(1)) return 0;
      if (fitsAt(MAX_MAIN_ZOOM)) return MAX_MAIN_ZOOM;
      let lo = 1;
      let hi = MAX_MAIN_ZOOM;
      for (let i = 0; i < 10; i += 1) {
        const mid = Math.sqrt(lo * hi);
        if (fitsAt(mid)) lo = mid;
        else hi = mid;
      }
      return lo;
    };

    const apply = (layout: Layout) => {
      el.dataset.main = layout.main;
      el.dataset.extra = layout.extra;
      el.style.setProperty("--rd-tower", String(layout.tower));
      el.style.setProperty("--rd-extra", String(layout.share));
    };

    /** Largest scale that fits with the main zone unzoomed (0: none). */
    const largestScale = () => {
      setMainZoom(1);
      if (fits(MAX_SCALE)) return MAX_SCALE;
      if (!fits(MIN_SCALE)) return 0;
      let lo = MIN_SCALE;
      let hi = MAX_SCALE;
      // Geometric steps: scale is a ratio, and 12 halvings of 0.15–4 land
      // within half a percent.
      for (let i = 0; i < 12; i += 1) {
        const mid = Math.sqrt(lo * hi);
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      return lo;
    };

    // Every arrangement is tried; the one that draws the main zone (units and
    // tower) largest wins.  The extras are held at the smallest size that is
    // still readable from the room, and the main zone is zoomed up into all
    // the room that leaves.  Nothing may be cut off or overlap: an
    // arrangement only counts when its full measured size fits.
    const layouts = buildLayouts(Boolean(el.querySelector(".rd-lane-tower")), Boolean(el.querySelector(".rd-extra > *")));
    const extraScale = (Math.min(W, H) * EXTRA_MIN_FONT_PER_HEIGHT) / EXTRA_BASE_FONT;
    let best: { layout: Layout; scale: number; zoom: number; main: number } | null = null;
    for (const layout of layouts) {
      apply(layout);
      const zoom = largestMainZoom(extraScale);
      // A tie keeps the earlier, simpler arrangement.
      if (zoom && (!best || extraScale * zoom > best.main * 1.005)) {
        best = { layout, scale: extraScale, zoom, main: extraScale * zoom };
      }
    }
    if (!best) {
      // A very small window: even at that floor nothing fits, so everything
      // shrinks together in whichever arrangement keeps it largest.
      for (const layout of layouts) {
        apply(layout);
        const scale = largestScale();
        if (!best || scale > best.scale * 1.005) best = { layout, scale, zoom: 1, main: scale };
      }
    }
    const chosen = best ?? { layout: layouts[0], scale: MIN_SCALE, zoom: 1, main: MIN_SCALE };
    apply(chosen.layout);
    // Room left over (the main zone is often limited by width) goes to the
    // extras: they grow while the main zone keeps exactly its size.
    if (chosen.zoom > 1) {
      const fitsWithMain = (scale: number) => {
        setMainZoom(Math.max(1, chosen.main / scale));
        return fits(scale);
      };
      let lo = chosen.scale;
      let hi = chosen.main;
      if (fitsWithMain(hi)) lo = hi;
      else {
        for (let i = 0; i < 9; i += 1) {
          const mid = Math.sqrt(lo * hi);
          if (fitsWithMain(mid)) lo = mid;
          else hi = mid;
        }
      }
      chosen.scale = lo;
      chosen.zoom = Math.max(1, chosen.main / lo);
    }
    setMainZoom(chosen.zoom);
    const scale = chosen.scale || MIN_SCALE;

    const m = measure(scale);
    const x = Math.max(0, (W - m.w * scale) / 2);
    const y = Math.max(0, (H - m.h * scale) / 2);
    el.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    setReady(true);
  }, [boxRef, contentRef]);

  useLayoutEffect(() => {
    fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fit, ...deps]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    let frame = 0;
    let timer = 0;
    // A drag-resize fires continuously; fit once it settles.
    const schedule = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        frame = requestAnimationFrame(fit);
      }, 120);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(box);
    // Text widens when a web font arrives, and `fonts.ready` can resolve
    // before a weight first used here has even started loading; refit after
    // every font load.
    document.fonts?.ready.then(schedule).catch(() => undefined);
    document.fonts?.addEventListener("loadingdone", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", schedule);
    };
  }, [boxRef, fit]);

  return ready;
}

/** Its own component, so the seconds ticking never re-render the roster. */
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  // Two cells of the header grid, not a box of its own, so the time shares
  // the headline baseline.
  return (
    <>
      <p className="rd-head-value rd-col-clock rd-clock tabular-nums">
        {format(now, "HH:mm")}
        <span className="rd-clock-sec">{format(now, ":ss")}</span>
      </p>
      <p className="rd-head-label rd-col-clock">Local time</p>
    </>
  );
}

function ListFallback({ group }: { group: ShiftRosterGroup }) {
  const sections: { title: string; members: ShiftRosterMember[] }[] = [
    // Leave, extra duty and duty change are in the status boxes above.
    { title: "On duty", members: group.members },
  ].filter((section) => section.members.length > 0);

  if (sections.length === 0) return <RosterComingSoon />;

  return (
    <div className="space-y-4">
      {sections.map((section) => (
        <section key={section.title}>
          <p className="rd-section-title">
            {section.title} <span className="rd-section-count">{section.members.length}</span>
          </p>
          <ul className="rd-list">
            {section.members.map((member) => (
              <li key={member.key} className="rd-list-item">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{member.name || "—"}</p>
                  {member.duty && <p className="truncate text-xs text-muted-foreground">{member.duty}</p>}
                </div>
                {member.position && <span className="rd-chip">{member.position}</span>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ControlButton({
  onClick,
  label,
  active,
  children,
}: {
  onClick: () => void;
  label: string;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={cn("rd-control", active && "rd-control-active")}
    >
      {children}
    </button>
  );
}

export default function RosterDisplayMode({
  date,
  slot,
  shiftTeams,
  isLive,
  followLive,
  onFollowLive,
  onShift,
  onShiftDay,
  onRefresh,
  onClose,
  gridModel,
  group,
  unpublishedMessage,
  offDuty,
  totalMembers,
  derivedFromSchedules,
  isFetching,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const live = isLive(slot.code);

  // ── Light / dark ──
  // Starts on the app's own theme unless the screen was set before; a wall
  // screen keeps its choice.  The page's `dark:` styles key off <html>, so the
  // root class is switched while the display is up and put back on close.
  const [theme, setTheme] = useState<DisplayTheme>(() => {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
    return document.documentElement.classList.contains("dark") ? "dark" : "light";
  });
  useLayoutEffect(() => {
    const root = document.documentElement;
    const hadDark = root.classList.contains("dark");
    const hadLight = root.classList.contains("light");
    root.classList.remove("light", "dark");
    root.classList.add(theme);
    window.localStorage.setItem(THEME_KEY, theme);
    return () => {
      root.classList.remove("light", "dark");
      if (hadDark) root.classList.add("dark");
      if (hadLight) root.classList.add("light");
    };
  }, [theme]);
  const toggleTheme = useCallback(() => setTheme((current) => (current === "dark" ? "light" : "dark")), []);
  const teams = shiftTeams[slot.code];

  const ready = useFitToBox(boxRef, contentRef, [gridModel, group, unpublishedMessage, slot.code]);

  // ── Full screen ──
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const sync = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    } else {
      rootRef.current?.requestFullscreen?.().catch(() => undefined);
    }
  }, []);

  const close = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    onClose();
  }, [onClose]);

  // ── Controls hide when the mouse is still, so the screen is only the roster ──
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    let timer = window.setTimeout(() => setIdle(true), IDLE_MS);
    const wake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), IDLE_MS);
    };
    window.addEventListener("mousemove", wake);
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("mousemove", wake);
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
    };
  }, []);

  // ── Back to the live shift once nobody is using the screen ──
  useEffect(() => {
    if (followLive) return;
    let timer = window.setTimeout(() => onFollowLive(true), RETURN_TO_LIVE_MS);
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => onFollowLive(true), RETURN_TO_LIVE_MS);
    };
    window.addEventListener("mousemove", reset);
    window.addEventListener("pointerdown", reset);
    window.addEventListener("keydown", reset);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("mousemove", reset);
      window.removeEventListener("pointerdown", reset);
      window.removeEventListener("keydown", reset);
    };
  }, [followLive, onFollowLive]);

  // ── Keyboard: ← → day, M/A/N or 1/2/3 shift, L live, F full screen, Esc close ──
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      const byKey: Record<string, ShiftCode> = { m: "M", a: "A", n: "N", "1": "M", "2": "A", "3": "N" };
      if (key === "escape") close();
      else if (key === "arrowleft") onShiftDay(-1);
      else if (key === "arrowright") onShiftDay(1);
      else if (key === "f") toggleFullscreen();
      else if (key === "l") onFollowLive(!followLive);
      else if (key === "t") toggleTheme();
      else if (byKey[key]) onShift(byKey[key]);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, followLive, onFollowLive, onShift, onShiftDay, toggleFullscreen, toggleTheme]);

  // The page behind must not scroll while the overlay is up.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(onRefresh, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [onRefresh]);

  // Stamped when fresh data lands, not on every render.
  const [updatedAt, setUpdatedAt] = useState(() => new Date());
  useEffect(() => {
    if (!isFetching) setUpdatedAt(new Date());
  }, [isFetching, gridModel, group]);

  const statusBoxes = useMemo(() => buildStatusBoxes(gridModel, group), [gridModel, group]);

  const onDutyCount = group ? group.members.length + group.extraDuty.length + group.dutyChange.length : null;

  let body: ReactNode;
  if (unpublishedMessage) {
    body = (
      <div className="rd-empty">
        <Hourglass className="h-10 w-10 text-[hsl(var(--gold))]" />
        <p className="text-xl font-semibold">{unpublishedMessage}</p>
      </div>
    );
  } else if (!group) {
    body = (
      <div className="rd-empty">
        <span className="rd-loader" />
        <p className="text-sm text-muted-foreground">Loading roster…</p>
      </div>
    );
  } else if (gridModel) {
    // Main zone: command block, units, tower & support.  Extras: the status
    // boxes and remarks, drawn smaller (see `.rd-main` in the CSS).
    body = (
      <>
        <RosterGrid model={gridModel} variant="display" aside={<RosterStatusBoxes boxes={statusBoxes} />} />
      </>
    );
  } else {
    body = (
      <div className="space-y-4">
        <RosterStatusBoxes boxes={statusBoxes} />
        <ListFallback group={group} />
      </div>
    );
  }

  return createPortal(
    <div
      ref={rootRef}
      className={cn("roster-display", theme === "dark" ? "dark" : "rd-light", idle && "rd-idle")}
      role="dialog"
      aria-modal="true"
      aria-label="Shift roster display"
    >
      <div className="rd-backdrop" aria-hidden />

      {/* ── Header ──
          A two-row grid: every headline (date, shift, team, clock) sits on one
          shared baseline in the top row, and each one's small label sits
          directly under it in the second row. ── */}
      <header className="rd-header">
        <div className={cn("rd-shift-mark", `rd-shift-${slot.code}`)}>
          <ShiftGlyph code={slot.code} className="h-[55%] w-[55%]" />
        </div>

        <p className="rd-head-value rd-col-date">{format(date, "d MMMM yyyy")}</p>
        <p className="rd-head-label rd-col-date">{format(date, "EEEE")} · Shift Roster</p>

        <p className="rd-head-value rd-col-shift rd-shift-name">{slot.name} Shift</p>
        <p className="rd-head-label rd-col-shift">
          <span className="tabular-nums">{formatWindow(slot.window)}</span>
          {live && (
            <span className="rd-live">
              <span className="rd-live-dot" />
              Live
            </span>
          )}
        </p>

        <p className="rd-head-value rd-col-team rd-team">
          {teams.length > 0 ? `Team ${teams.join(" / ")}` : "No team"}
        </p>
        <p className="rd-head-label rd-col-team">On duty</p>

        <span className="rd-divider" aria-hidden />

        <Clock />
      </header>
      <div className="rd-rule" aria-hidden />

      {/* ── The roster, fitted to whatever room is left ── */}
      <main ref={boxRef} className="rd-box">
        <div ref={contentRef} className={cn("rd-stage", ready ? "opacity-100" : "opacity-0")}>
          {body}
        </div>
      </main>

      {/* ── Footer ── */}
      <footer className="rd-footer">
        <div className="flex flex-wrap items-center gap-x-[calc(var(--u)*2)] gap-y-1">
          {onDutyCount !== null && (
            <span className="rd-foot-item">
              <Users className="rd-foot-icon" />
              <b>{onDutyCount}</b> on duty
            </span>
          )}
          {offDuty.nightOffTeams.length > 0 && (
            <span className="rd-foot-item">
              Night off <b>Team {offDuty.nightOffTeams.join(", ")}</b>
            </span>
          )}
          {offDuty.clearOffTeams.length > 0 && (
            <span className="rd-foot-item">
              Clear off <b>Team {offDuty.clearOffTeams.join(", ")}</b>
            </span>
          )}
          {totalMembers !== null && (
            <span className="rd-foot-item">
              <b>{totalMembers}</b> entries across all shifts
            </span>
          )}
          {derivedFromSchedules && <span className="rd-foot-warn">Derived from duty schedules</span>}
        </div>
        <span className="rd-foot-item">
          {followLive && <Radio className="rd-foot-icon text-[hsl(var(--gold))]" />}
          {followLive ? "Following the live shift · " : "Back to the live shift after 2 min idle · "}Updated {format(updatedAt, "HH:mm")}
        </span>
      </footer>

      {/* ── Controls: appear on mouse movement ── */}
      <div className="rd-controls">
        <ControlButton onClick={() => onShiftDay(-1)} label="Previous day (←)">
          <ChevronLeft className="h-4 w-4" />
        </ControlButton>
        <ControlButton onClick={() => onShiftDay(1)} label="Next day (→)">
          <ChevronRight className="h-4 w-4" />
        </ControlButton>
        <span className="rd-controls-sep" />
        {SHIFT_SLOTS.map((option) => (
          <ControlButton
            key={option.code}
            onClick={() => onShift(option.code)}
            label={`${option.name} shift (${option.code})`}
            active={option.code === slot.code}
          >
            <ShiftGlyph code={option.code} className="h-4 w-4" />
            <span className="text-xs font-semibold">{option.code}</span>
          </ControlButton>
        ))}
        <span className="rd-controls-sep" />
        <ControlButton onClick={() => onFollowLive(!followLive)} label="Follow the live shift (L)" active={followLive}>
          <Radio className="h-4 w-4" />
          <span className="text-xs font-semibold">Live</span>
        </ControlButton>
        <ControlButton
          onClick={toggleTheme}
          label={theme === "dark" ? "Light theme (T)" : "Dark theme (T)"}
        >
          {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </ControlButton>
        <ControlButton onClick={toggleFullscreen} label={isFullscreen ? "Exit full screen (F)" : "Full screen (F)"}>
          {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </ControlButton>
        <ControlButton onClick={close} label="Close display (Esc)">
          <X className="h-4 w-4" />
        </ControlButton>
      </div>
    </div>,
    document.body,
  );
}
