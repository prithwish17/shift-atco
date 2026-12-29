import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { format } from "date-fns";
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Moon,
  Radio,
  Sun,
  Sunset,
  X,
} from "lucide-react";

import BoardRoster, { Command } from "./BoardRoster";
import { useBoardFit } from "./useBoardFit";
import type { RosterGridModel } from "@/lib/rosterGrid";
import { SHIFT_SLOTS, type ShiftCode, type ShiftRosterGroup } from "@/lib/shiftRoster";
import { cn } from "@/lib/utils";

import "@fontsource-variable/roboto-condensed";
import "./rosterDisplay.css";

type DisplayTheme = "light" | "dark";
const THEME_KEY = "roster-display-theme";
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
  now: Date;
  refreshFailed: boolean;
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
  derivedFromSchedules: boolean;
}

function ShiftGlyph({ code, className }: { code: ShiftCode; className?: string }) {
  const Icon = code === "M" ? Sun : code === "A" ? Sunset : Moon;
  return <Icon className={className} aria-hidden />;
}

function formatWindow(window: string) {
  return window.replace(/(\d{2})(\d{2})/g, "$1:$2").replace(/\s*–\s*/, " – ");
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
  now,
  refreshFailed,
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
  derivedFromSchedules,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const live = isLive(slot.code);

  // ── Light / dark ──
  const [theme, setTheme] = useState<DisplayTheme>(() => {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
    return "dark";
  });
  useEffect(() => {
    window.localStorage.setItem(THEME_KEY, theme);
  }, [theme]);
  const toggleTheme = useCallback(() => setTheme((current) => (current === "dark" ? "light" : "dark")), []);
  const teams = shiftTeams[slot.code];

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
    // Hidden boards catch up through the roster query's stale-on-focus check.
    const timer = window.setInterval(() => {
      if (!document.hidden && navigator.onLine) onRefresh();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [onRefresh]);

  const body = useMemo(() => {
    if (unpublishedMessage) return <p className="rd-empty">{unpublishedMessage}</p>;
    if (!group) return <p className="rd-empty">{refreshFailed ? "Roster unavailable" : "Loading roster…"}</p>;
    return <BoardRoster model={gridModel} group={group} />;
  }, [group, gridModel, unpublishedMessage, refreshFailed]);
  useBoardFit(contentRef, body);

  return createPortal(
    <div
      ref={rootRef}
      className={cn("roster-display", theme === "dark" ? "dark" : "rd-light", idle && "rd-idle")}
      role="dialog"
      aria-modal="true"
      aria-label="Shift roster display"
    >
      <header className="rd-header">
        <div className="rd-shift">
          <ShiftGlyph code={slot.code} className="rd-glyph" />
          <div>
            <b>{slot.name} Shift</b>
            <div className="rd-window">Team {teams.join(" / ") || "—"} · {formatWindow(slot.window)}</div>
          </div>
        </div>
        {group && !unpublishedMessage && gridModel && <Command model={gridModel} />}
        <div className="rd-date">
          <b>{format(date, "EEE, d MMM yyyy")}</b>
          {derivedFromSchedules && <div>From schedules</div>}
          <div className="rd-location">
            <span className="rd-airport">NSCBIA Kolkata</span>
            {refreshFailed && group ? <strong className="rd-warning">Refresh failed</strong> :
              live && group && !unpublishedMessage && (
                <span><strong className="rd-live">Live</strong> <time>{format(now, "HH:mm")}</time></span>
              )}
          </div>
        </div>
      </header>
      <main ref={contentRef} className="rd-stage">{body}</main>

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
