import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { addDays, format, isSameDay, isToday, parseISO } from "date-fns";
import {
  CalendarDays,
  ChevronLeft,
  Hourglass,
  ChevronRight,
  LayoutGrid,
  List,
  Monitor,
  Moon,
  Search,
  Sun,
  Sunset,
  Users,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import RosterGrid from "@/components/roster/RosterGrid";
import RosterComingSoon, { ROSTER_COMING_SOON_MESSAGE } from "@/components/roster/RosterComingSoon";
import RosterProvisionalNotice from "@/components/roster/RosterProvisionalNotice";
import RosterDisplayMode from "@/components/roster/RosterDisplayMode";
import { ROSTER_TYPE as T } from "@/components/roster/typography";
import { useAuth } from "@/contexts/AuthContext";
import { FIRST_HALF_LAST_DAY, useRosterVisibility } from "@/hooks/useRosterPublication";
import { useShiftRoster } from "@/hooks/useShiftRoster";
import { useUserProfile } from "@/hooks/useUsers";
import { buildRosterGrid, countMatches, type RosterGridModel } from "@/lib/rosterGrid";
import {
  filterShiftRosterDay,
  getCurrentShiftCode,
  getOffDutyTeamsForDate,
  getShiftTeamsForDate,
  SHIFT_SLOTS,
  type ShiftCode,
  type ShiftRosterGroup,
  type ShiftRosterMember,
} from "@/lib/shiftRoster";
import { cn } from "@/lib/utils";

type ViewMode = "grid" | "list";

/**
 * ShiftRosterView — the shared "who is on duty" view for supervisor, employee
 * and WSO.
 *
 * A user selects two things: a date and a shift.  The team is never selected —
 * it comes from the same duty-rotation rule the supervisor side uses
 * (`teamDutyRotation`), which says which team is on M/A/N for any given date.
 *
 * One shift is shown at a time so the same layout works on a phone and on a
 * desktop; the roster itself flows into more columns as the screen widens.
 */

interface Props {
  /**
   * Rendered in the header — e.g. the WSO/supervisor "Fetch Latest" button.
   * Receives the selected date and shift so a sync can target exactly the tab
   * on screen; the scraper serves one tab per team and shift, so a sync given
   * only a date has to fan out across every shift.
   */
  actions?: (context: { isoDate: string; shift: string }) => ReactNode;
  /** Extra line under the title, for role-specific wording. */
  description?: string;
  /** When true, the top header is rendered in DashboardLayout rather than in-page. */
  hideHeaderTitle?: boolean;
  /** Employee portal: hide months not yet published by a supervisor or admin. */
  hideUnpublished?: boolean;
}

/**
 * Each shift is recognisable before its name is read: sun, sunset, moon, each
 * on a soft tint.  The tint stays on the icon only — "selected" is always the
 * primary colour, so the two never get confused.
 */
const SHIFT_STYLE: Record<ShiftCode, { chip: string }> = {
  M: { chip: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
  A: { chip: "bg-orange-500/15 text-orange-600 dark:text-orange-400" },
  N: { chip: "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300" },
};

function ShiftIcon({ code, className }: { code: ShiftCode; className?: string }) {
  const Icon = code === "M" ? Sun : code === "A" ? Sunset : Moon;
  return <Icon className={className} aria-hidden />;
}

/** "0700 – 1300" → "07:00–13:00". */
function formatShiftWindow(window: string) {
  return window.replace(/(\d{2})(\d{2})/g, "$1:$2").replace(/\s*–\s*/, "–");
}

/** Marks the shift that is running right now. */
function NowTag({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full bg-emerald-500 px-1.5 py-0.5 uppercase tracking-wider text-white shadow-sm",
        T.tag,
        className,
      )}
    >
      <span className="relative flex h-1.5 w-1.5">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white/80" />
        <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-white" />
      </span>
      Now
    </span>
  );
}

/** Panel tone, kept muted so the names stay the loudest thing on screen. */
const SHIFT_TONE = {
  header: "bg-primary/5 border-primary/20",
  badge: "bg-primary/10 text-foreground",
  dot: "bg-primary",
};

const DAY_STRIP_RADIUS = 3;

/** Names flow into more columns as the screen widens, rather than one long list. */
const MEMBER_GRID = "grid grid-cols-1 gap-x-6 gap-y-0.5 sm:grid-cols-2 xl:grid-cols-3";

/**
 * Name on top, the duty (ACC, ALPHA, …) underneath it, and the operational
 * position in the badge on the right.
 *
 * `member.duty` is the roster's `position` column (position/mark/remark/half)
 * and `member.position` is its `unit` column — the two are named for what they
 * mean operationally, not for the column they came from.
 */
function MemberRow({ member }: { member: ShiftRosterMember }) {
  return (
    <li className="flex items-start justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/60">
      <div className="min-w-0 flex-1">
        <p className={cn("truncate font-medium", T.body)}>{member.name || "—"}</p>
        {member.duty && (
          <p className={cn("truncate text-muted-foreground", T.meta)}>{member.duty}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {member.isOffTeam && (
          <Badge variant="outline" className={cn("h-5 px-1.5", T.tag)}>
            {member.team}
          </Badge>
        )}
        {member.position && (
          <Badge variant="secondary" className={cn("h-5 max-w-[7rem] truncate px-1.5", T.tag)}>
            {member.position}
          </Badge>
        )}
      </div>
    </li>
  );
}

function MemberSection({ title, members }: { title: string; members: ShiftRosterMember[] }) {
  if (members.length === 0) return null;

  return (
    <div className="border-t pt-2">
      <p className={cn("px-2 pb-1 text-muted-foreground", T.section)}>
        {title} · {members.length}
      </p>
      <ul className={MEMBER_GRID}>
        {members.map((member) => (
          <MemberRow key={member.key} member={member} />
        ))}
      </ul>
    </div>
  );
}

/**
 * `teams` is passed in rather than read off `group` so the team on duty comes
 * straight from the rotation rule for the selected date — it must never depend
 * on whether roster rows have loaded.
 */
function ShiftPanel({
  slot,
  teams,
  group,
  viewMode,
  gridModel,
  search,
}: {
  slot: (typeof SHIFT_SLOTS)[number];
  teams: string[];
  group: ShiftRosterGroup | null;
  viewMode: ViewMode;
  gridModel: RosterGridModel | null;
  search: string;
}) {
  const tone = SHIFT_TONE;
  const onDutyCount = group
    ? group.members.length + group.extraDuty.length + group.dutyChange.length
    : 0;

  return (
    <Card className="overflow-hidden border-border/80 shadow-sm">
      <div className={cn("border-b px-3 py-3", tone.header)}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", tone.dot)} aria-hidden />
            <div className="min-w-0">
              <p className={cn("truncate", T.hero)}>{slot.name} shift</p>
              <p className={cn("mt-0.5 tabular-nums text-muted-foreground", T.meta)}>{formatShiftWindow(slot.window)}</p>
            </div>
          </div>

          {/* The team is derived, never chosen — it is the headline of the panel. */}
          <div className="flex shrink-0 items-center gap-2">
            <div className="text-right">
              <p className={cn("mb-0.5 text-muted-foreground", T.section)}>
                On duty
              </p>
              {teams.length > 0 ? (
                <p className={cn("rounded-md px-2 py-0.5", T.title, tone.badge)}>
                  Team {teams.join(" / ")}
                </p>
              ) : (
                <p className={cn("text-muted-foreground", T.body)}>No team</p>
              )}
            </div>
          </div>
        </div>
      </div>

      <CardContent className="space-y-2 p-2">
        {!group ? (
          <div className="space-y-2 p-1">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : (
          <>
            <p className={cn("px-2 text-muted-foreground", T.section)}>
              <Users className="mr-1 inline h-3 w-3" />
              {onDutyCount} on duty
            </p>

            {/* The grid is the roster as published; the list is the flattened
                fallback for dates that only exist as duty codes. */}
            {viewMode === "grid" && gridModel ? (
              <RosterGrid model={gridModel} search={search} />
            ) : group.members.length === 0 && onDutyCount === 0 && group.onLeave.length === 0 ? (
              <RosterComingSoon />
            ) : (
              <ul className={MEMBER_GRID}>
                {group.members.map((member) => (
                  <MemberRow key={member.key} member={member} />
                ))}
              </ul>
            )}

            {/* The grid carries its own Extra Duty / Duty Change bands, so
                these would be a second copy of the same names. */}
            {!(viewMode === "grid" && gridModel) && (
              <>
                <MemberSection title="Extra duty" members={group.extraDuty} />
                <MemberSection title="Duty change" members={group.dutyChange} />
                <MemberSection title="On leave" members={group.onLeave} />
              </>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function ShiftRosterView({ actions, description, hideHeaderTitle, hideUnpublished }: Props) {
  const today = useMemo(() => new Date(), []);
  const [selectedDate, setSelectedDate] = useState(() => format(today, "yyyy-MM-dd"));
  const [anchorDate, setAnchorDate] = useState(() => today);
  const [search, setSearch] = useState("");
  // Opens on the shift that is actually running, so the first thing shown is
  // the shift in progress rather than always Morning.
  const [selectedShift, setSelectedShift] = useState<ShiftCode>(() => getCurrentShiftCode());
  // The grid is the roster as it is actually published, so it is the default.
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  // Display mode: the roster full-window for a wall monitor.  Kept in the URL
  // (`?display=1`) so a screen can be bookmarked straight into it.
  const [searchParams, setSearchParams] = useSearchParams();
  const displayOpen = searchParams.get("display") === "1";
  const setDisplayOpen = useCallback(
    (open: boolean) => {
      setSearchParams(
        (params) => {
          const next = new URLSearchParams(params);
          if (open) next.set("display", "1");
          else next.delete("display");
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  // On a wall screen the roster follows the shift that is running, moving on
  // at each shift change.  Picking a day or shift by hand turns it off.
  const [followLive, setFollowLive] = useState(true);

  // On the employee portal an unpublished future month is never fetched; the
  // supervisor and WSO pages see every month.  The rotation header below is a
  // fixed rule, so it still shows.
  const { isDateVisible, monthVisibility, isLoading: visibilityLoading } = useRosterVisibility({
    showAll: !hideUnpublished,
  });
  const dateVisible = isDateVisible(selectedDate);
  // A month released only up to the 15th hides the days after it.
  const monthHalfPublished = monthVisibility(selectedDate) === "first_half";
  const rosterUnpublished = !visibilityLoading && !dateVisible;
  const { data, isLoading, isFetching } = useShiftRoster(dateVisible ? selectedDate : "");

  // Used only to mark and jump to the signed-in employee's own cells.  Every
  // role gets it: a WSO looking for themselves has the same problem.
  const { user } = useAuth();
  const { profile } = useUserProfile(user?.id);
  const currentUserName = profile?.full_name ?? "";

  const dayStrip = useMemo(
    () =>
      Array.from({ length: DAY_STRIP_RADIUS * 2 + 1 }, (_, index) =>
        addDays(anchorDate, index - DAY_STRIP_RADIUS),
      ),
    [anchorDate],
  );

  // Team on duty comes straight from the rotation rule, so it is correct the
  // instant a date is picked and stays correct if the roster query is slow,
  // empty or failing.  Reading it off the fetched day made the selector show
  // the previously-viewed date's teams while the new date loaded.
  const shiftTeams = useMemo(() => getShiftTeamsForDate(selectedDate), [selectedDate]);
  const offDuty = useMemo(() => getOffDutyTeamsForDate(selectedDate), [selectedDate]);

  // Roster rows for a different date must never be shown under this date's
  // header, so anything not matching the selection counts as still loading.
  const dayForSelectedDate = data && data.isoDate === selectedDate ? data : null;
  // The list filters on search; the grid highlights instead, because dropping
  // rows out of a matrix destroys the adjacency that gives it its meaning.
  const day = useMemo(() => {
    if (!dayForSelectedDate) return null;
    return viewMode === "list" ? filterShiftRosterDay(dayForSelectedDate, search) : dayForSelectedDate;
  }, [dayForSelectedDate, search, viewMode]);
  const activeSlot = SHIFT_SLOTS.find((slot) => slot.code === selectedShift) ?? SHIFT_SLOTS[0];
  const activeGroup = day?.groups.find((group) => group.code === selectedShift) ?? null;

  // Built from the raw rows, whose `unit` and `position` still carry the sheet's
  // row and column coordinates.  Null when this date only exists as duty codes,
  // which have no coordinates — the view then stays on the list.
  const gridModel = useMemo(() => {
    if (!dayForSelectedDate || dayForSelectedDate.rows.length === 0) return null;
    const model = buildRosterGrid(
      dayForSelectedDate.rows,
      selectedDate,
      selectedShift,
      activeSlot.name,
      shiftTeams[selectedShift],
      // A wall screen is for everyone, so it never singles out whoever signed in.
      displayOpen ? "" : currentUserName,
    );
    return model.total > 0 ? model : null;
  }, [dayForSelectedDate, selectedDate, selectedShift, activeSlot.name, shiftTeams, currentUserName, displayOpen]);

  const gridMatches = useMemo(
    () => (gridModel && search.trim() ? countMatches(gridModel, search) : 0),
    [gridModel, search],
  );

  const selectedDateObj = useMemo(() => parseISO(selectedDate), [selectedDate]);

  // The strip is wider than a phone, so keep the selected day in view instead
  // of leaving it clipped behind the next-week arrow.  Deferred a frame because
  // on first mount the strip has not been laid out yet and the scroll is a
  // no-op, which left the selected day stuck at the edge.
  const selectedDayRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      selectedDayRef.current?.scrollIntoView({ block: "nearest", inline: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedDate, anchorDate]);

  // Which shift is running now.  The night shift runs past midnight, so between
  // 00:00 and 07:00 it is still the previous date's night.  Ticks each minute so
  // the tag moves on at a shift change without a reload.
  // Ticks on the minute (not a minute after the page opened), so at 13:00:00
  // the wall screen moves to the Afternoon roster then, not up to 59s later.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      const current = new Date();
      setNow(current);
      const msToNextMinute = 60_000 - (current.getSeconds() * 1000 + current.getMilliseconds());
      timer = window.setTimeout(tick, msToNextMinute + 50);
    };
    const first = new Date();
    timer = window.setTimeout(tick, 60_000 - (first.getSeconds() * 1000 + first.getMilliseconds()) + 50);
    return () => window.clearTimeout(timer);
  }, []);
  const liveShift = useMemo(() => {
    const code = getCurrentShiftCode(now);
    const date = code === "N" && now.getHours() < 7 ? addDays(now, -1) : now;
    return { code, isoDate: format(date, "yyyy-MM-dd") };
  }, [now]);
  const isLiveShift = (code: ShiftCode) => liveShift.isoDate === selectedDate && liveShift.code === code;

  // Keyed on the shift itself, not on the clock, so it fires at a shift
  // change rather than every minute.
  const liveDate = liveShift.isoDate;
  const liveCode = liveShift.code;
  useEffect(() => {
    if (!displayOpen || !followLive) return;
    setSelectedDate(liveDate);
    setAnchorDate(parseISO(liveDate));
    setSelectedShift(liveCode);
  }, [displayOpen, followLive, liveDate, liveCode]);

  const queryClient = useQueryClient();
  const refreshRoster = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["shift-roster", selectedDate] });
  }, [queryClient, selectedDate]);

  // The wall screen always opens on the shift running now and follows it from
  // there: Morning until 13:00, Afternoon until 19:00, then Night.  Also covers
  // arriving through the Live Board menu entry, which opens the page with
  // `?display=1` already set.
  const openDisplay = () => setDisplayOpen(true);
  useEffect(() => {
    if (displayOpen) setFollowLive(true);
  }, [displayOpen]);

  // The compact bar appears once the picker has scrolled up under the app's own
  // header, so the date and shift being looked at are never out of sight.
  const consoleRef = useRef<HTMLDivElement>(null);
  const [headerOffset, setHeaderOffset] = useState(56);
  const [showCompactBar, setShowCompactBar] = useState(false);
  // Centred over the roster, not the window, so it clears the sidebar.
  const rootRef = useRef<HTMLDivElement>(null);
  const [barCenter, setBarCenter] = useState<number | undefined>(undefined);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const rect = root.getBoundingClientRect();
      setBarCenter(Math.round(rect.left + rect.width / 2));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  useEffect(() => {
    const header = document.querySelector("header");
    const offset = header ? Math.round(header.getBoundingClientRect().height) : 56;
    setHeaderOffset(offset);

    const target = consoleRef.current;
    if (!target) return;
    const observer = new IntersectionObserver(
      ([entry]) => setShowCompactBar(!entry.isIntersecting && entry.boundingClientRect.top < offset),
      { rootMargin: `-${offset}px 0px 0px 0px` },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  const goToToday = () => {
    setAnchorDate(today);
    setSelectedDate(format(today, "yyyy-MM-dd"));
  };

  return (
    // `crisp-borders` is not a layout hook — it lifts the dark theme's border
    // tokens for this page so the grid's 1px rules stay visible (see index.css).
    <div ref={rootRef} className="crisp-borders space-y-3">
      {/* ── Title (Only when not rendered in DashboardLayout header) ── */}
      {!hideHeaderTitle && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold leading-tight sm:text-3xl">Shift Roster</h1>
            <p className="text-sm text-muted-foreground">
              {description || "Pick a date and a shift — the team on duty comes from the duty rotation."}
            </p>
          </div>
          {actions && (
            <div className="flex shrink-0 flex-wrap gap-2">
              {actions({ isoDate: selectedDate, shift: activeSlot.name })}
            </div>
          )}
        </div>
      )}

      {/* ── Compact bar: keeps the date and shift in view once the picker
            has scrolled away.  Fixed rather than sticky: the layout's <main>
            is overflow:auto, which stops sticky from following the page. ── */}
      <button
        type="button"
        onClick={() => consoleRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
        tabIndex={showCompactBar ? 0 : -1}
        aria-hidden={!showCompactBar}
        style={{ top: headerOffset + 8, left: barCenter }}
        className={cn(
          "fixed z-30 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-border/60 bg-background/95 px-3 py-1.5 shadow-md backdrop-blur transition-all duration-200",
          T.body,
          showCompactBar ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-2 opacity-0",
        )}
        title="Back to the date and shift picker"
      >
          <CalendarDays className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="font-semibold tabular-nums">{format(selectedDateObj, "EEE d MMM")}</span>
          <span className="h-3 w-px bg-border" />
          <ShiftIcon code={activeSlot.code} className="h-3.5 w-3.5" />
          <span className="font-semibold">{activeSlot.name}</span>
          <span className="rounded-full bg-primary/10 px-1.5 py-px font-semibold text-primary">
            Team {shiftTeams[activeSlot.code].join(" / ") || "—"}
          </span>
          {isLiveShift(activeSlot.code) && <NowTag />}
      </button>

      {/* ── Picker: date, then shift, then search — the order it is used in ── */}
      <Card ref={consoleRef} className="overflow-hidden border-border/60 shadow-sm">
        <CardContent className="space-y-3 p-3 sm:p-4">
          {/* Month, and the two ways to jump: back to today, or any date */}
          <div className="flex items-center justify-between gap-2">
            <p className={cn("tracking-tight", T.title)}>
              {format(selectedDateObj, "MMMM yyyy")}
            </p>
            <div className="flex items-center gap-1">
              {!isSameDay(selectedDateObj, today) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn("h-7 px-2 font-semibold text-primary hover:bg-primary/10 hover:text-primary", T.body)}
                  onClick={goToToday}
                >
                  Back to today
                </Button>
              )}
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-muted-foreground hover:text-foreground"
                    aria-label="Pick a date"
                    title="Pick a date"
                  >
                    <CalendarDays className="h-4 w-4" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="end">
                  <Calendar
                    mode="single"
                    selected={selectedDateObj}
                    onSelect={(d) => {
                      if (!d) return;
                      setSelectedDate(format(d, "yyyy-MM-dd"));
                      setAnchorDate(d);
                    }}
                    initialFocus
                    className="p-3 pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>
            </div>
          </div>

          {/* Week strip — fits the card, so there is nothing to scroll */}
          <div className="flex items-center gap-1 sm:gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
              onClick={() => setAnchorDate((current) => addDays(current, -7))}
              aria-label="Previous week"
              title="Previous week"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>

            <div className="grid min-w-0 flex-1 grid-cols-7 gap-0.5 sm:gap-1.5">
              {dayStrip.map((date) => {
                const dateKey = format(date, "yyyy-MM-dd");
                const isSelected = dateKey === selectedDate;
                const marksToday = isToday(date);

                return (
                  <button
                    key={dateKey}
                    ref={isSelected ? selectedDayRef : undefined}
                    type="button"
                    onClick={() => setSelectedDate(dateKey)}
                    aria-pressed={isSelected}
                    aria-label={`${format(date, "EEEE d MMMM")}${marksToday ? ", today" : ""}`}
                    className={cn(
                      "flex min-w-0 select-none flex-col items-center rounded-xl py-1.5 transition-colors duration-150",
                      isSelected
                        ? "bg-primary text-primary-foreground shadow-sm shadow-primary/30"
                        : "text-foreground hover:bg-muted",
                    )}
                  >
                    <span
                      className={cn(
                        "font-semibold uppercase tracking-wider",
                        T.meta,
                        isSelected ? "text-primary-foreground/80" : "text-muted-foreground",
                      )}
                    >
                      {format(date, "EEEEE")}
                      <span className="hidden sm:inline">{format(date, "EEE").slice(1)}</span>
                    </span>
                    <span className={cn("tabular-nums", T.hero)}>
                      {format(date, "d")}
                    </span>
                    {/* Today is a dot, so it never competes with the selection */}
                    <span
                      className={cn(
                        "mt-0.5 h-1 w-1 rounded-full",
                        marksToday ? (isSelected ? "bg-primary-foreground" : "bg-primary") : "bg-transparent",
                      )}
                    />
                  </button>
                );
              })}
            </div>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
              onClick={() => setAnchorDate((current) => addDays(current, 7))}
              aria-label="Next week"
              title="Next week"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          {/* Shift — icon, time and team on every tile, and which one is running */}
          <div className="grid grid-cols-3 gap-1.5 sm:gap-2" role="radiogroup" aria-label="Shift">
            {SHIFT_SLOTS.map((slot) => {
              const isSelected = selectedShift === slot.code;
              const teamLabel = shiftTeams[slot.code].join(" / ") || "—";
              const live = isLiveShift(slot.code);

              return (
                <button
                  key={slot.code}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => setSelectedShift(slot.code)}
                  aria-label={`${slot.name} shift, ${formatShiftWindow(slot.window)}, Team ${teamLabel}${live ? ", on now" : ""}`}
                  className={cn(
                    "relative flex min-w-0 select-none flex-col items-start gap-1 rounded-xl border p-1.5 text-left transition-all duration-150 sm:p-2.5",
                    isSelected
                      ? "border-primary bg-primary/[0.06] shadow-sm ring-1 ring-primary/30"
                      : "border-border/60 bg-card hover:border-border hover:bg-muted/40",
                  )}
                >
                  <div className="flex w-full items-center gap-1 sm:gap-1.5">
                    <span
                      className={cn(
                        "flex h-5 w-5 shrink-0 items-center justify-center rounded-md sm:h-6 sm:w-6 sm:rounded-lg",
                        SHIFT_STYLE[slot.code].chip,
                      )}
                    >
                      <ShiftIcon code={slot.code} className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
                    </span>
                    <span className={cn("truncate tracking-tight", T.title)}>{slot.name}</span>
                    {live && <NowTag className="ml-auto hidden sm:inline-flex" />}
                  </div>
                  <div className="flex w-full flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <span
                      className={cn(
                        "rounded-md px-1.5 py-0.5 font-semibold",
                        T.meta,
                        isSelected ? "bg-primary text-primary-foreground" : "bg-muted text-foreground/80",
                      )}
                    >
                      Team {teamLabel}
                    </span>
                  </div>
                  {/* On a phone the tag sits on the corner, out of the name's way */}
                  {live && <NowTag className="absolute -top-1.5 right-1.5 sm:hidden" />}
                </button>
              );
            })}
          </div>

          {/* Search and view — the least used, so last and quietest */}
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1 sm:max-w-sm">
              <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search name, position, unit…"
                className="h-9 rounded-full border-transparent bg-muted/60 pl-8 pr-8 text-xs md:text-xs shadow-none focus-visible:border-border focus-visible:bg-background"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                  aria-label="Clear search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {viewMode === "grid" && search.trim() && (
              <Badge variant="secondary" className={cn("h-7 shrink-0 rounded-full px-2.5 font-medium", T.body)}>
                {gridMatches} {gridMatches === 1 ? "match" : "matches"}
              </Badge>
            )}

            {isFetching && !isLoading && (
              <Badge variant="outline" className={cn("h-7 shrink-0 animate-pulse rounded-full px-2.5 text-muted-foreground", T.body)}>
                Refreshing
              </Badge>
            )}

            <div className="ml-auto flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={openDisplay}
                className="h-9 gap-1.5 rounded-full px-3"
                title="Show the roster full-window on a large screen"
              >
                <Monitor className="h-3.5 w-3.5" />
                <span className={cn("hidden font-medium sm:inline", T.body)}>Display</span>
              </Button>

              {gridModel && (
                <ToggleGroup
                  type="single"
                  value={viewMode}
                  onValueChange={(value) => value && setViewMode(value as ViewMode)}
                  className="h-9 gap-0.5 rounded-full bg-muted/60 p-1"
                  aria-label="View"
                >
                  <ToggleGroupItem
                    value="grid"
                    aria-label="Grid view"
                    className="h-7 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm"
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                    <span className={cn("hidden font-medium sm:inline", T.body)}>Grid</span>
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="list"
                    aria-label="List view"
                    className="h-7 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm"
                  >
                    <List className="h-3.5 w-3.5" />
                    <span className={cn("hidden font-medium sm:inline", T.body)}>List</span>
                  </ToggleGroupItem>
                </ToggleGroup>
              )}

              {actions && <div className="shrink-0">{actions({ isoDate: selectedDate, shift: activeSlot.name })}</div>}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ── The selected shift roster panel ── */}
      {rosterUnpublished ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
            <Hourglass className="h-6 w-6 text-amber-500" />
            <p className={cn("font-medium", T.title)}>
              {monthHalfPublished
                ? `Only the 1st–${FIRST_HALF_LAST_DAY}th of the ${format(selectedDateObj, "MMMM yyyy")} roster is published so far`
                : `The ${format(selectedDateObj, "MMMM yyyy")} roster is not published yet`}
            </p>
            <p className={cn("text-muted-foreground", T.body)}>
              {monthHalfPublished
                ? "The rest of the month will appear here once a supervisor publishes the full month."
                : "It will appear here once a supervisor publishes it."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <ShiftPanel
          slot={activeSlot}
          teams={shiftTeams[activeSlot.code]}
          group={activeGroup}
          viewMode={viewMode}
          gridModel={gridModel}
          search={search}
        />
      )}

      {/* ── Context line ── */}
      <div className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-1 text-muted-foreground", T.meta)}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {offDuty.nightOffTeams.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
              Night off:{" "}
              <span className="font-semibold text-foreground">Team {offDuty.nightOffTeams.join(", ")}</span>
            </span>
          )}
          {offDuty.clearOffTeams.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
              Clear off:{" "}
              <span className="font-semibold text-foreground">Team {offDuty.clearOffTeams.join(", ")}</span>
            </span>
          )}
          {day && (
            <span className="inline-flex items-center gap-1">
              <Users className="h-3 w-3 text-muted-foreground" />
              <span className="font-medium text-foreground">{day.totalMembers}</span> entries across all shifts
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {day?.source === "schedules" && (
            <span className="text-amber-600 dark:text-amber-400 font-medium">
              Derived from duty schedules — no published roster for this date
            </span>
          )}
          {day?.source === "empty" && !search && <span>{ROSTER_COMING_SOON_MESSAGE}</span>}
        </div>
      </div>

      <RosterProvisionalNotice />

      {displayOpen && (
        <RosterDisplayMode
          date={selectedDateObj}
          slot={activeSlot}
          shiftTeams={shiftTeams}
          isLive={isLiveShift}
          followLive={followLive}
          onFollowLive={setFollowLive}
          onShift={(code) => {
            setFollowLive(false);
            setSelectedShift(code);
          }}
          onShiftDay={(days) => {
            setFollowLive(false);
            const next = addDays(selectedDateObj, days);
            setSelectedDate(format(next, "yyyy-MM-dd"));
            setAnchorDate(next);
          }}
          onRefresh={refreshRoster}
          onClose={() => setDisplayOpen(false)}
          gridModel={viewMode === "grid" ? gridModel : null}
          // Unfiltered: the page's search narrows the list, never the wall screen.
          group={dayForSelectedDate?.groups.find((g) => g.code === selectedShift) ?? null}
          unpublishedMessage={
            rosterUnpublished
              ? monthHalfPublished
                ? `Only the 1st–${FIRST_HALF_LAST_DAY}th of the ${format(selectedDateObj, "MMMM yyyy")} roster is published so far`
                : `The ${format(selectedDateObj, "MMMM yyyy")} roster is not published yet`
              : null
          }
          offDuty={offDuty}
          totalMembers={day ? day.totalMembers : null}
          derivedFromSchedules={day?.source === "schedules"}
          isFetching={isFetching}
        />
      )}
    </div>
  );
}
