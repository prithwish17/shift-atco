import { useMemo, useRef, useState } from "react";
import { addDays, eachDayOfInterval, format, isToday, isTomorrow, parseISO, subDays } from "date-fns";
import {
  AlertTriangle,
  ArrowRight,
  CalendarIcon,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  Loader2,
  Plus,
  Search,
  ShieldCheck,
  Users,
} from "lucide-react";

import { DashboardLayout } from "@/components/DashboardLayout";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useSupervisorScheduleMembers } from "@/hooks/useSupervisorScheduleMembers";
import { useEmployeeHistory } from "@/hooks/useEmployeeHistory";
import { useLogDecision } from "@/hooks/useComplianceAudit";
import { useApplyRuleOverrides } from "@/hooks/useApplyRuleOverrides";
import { useApplyRuleRegistry } from "@/hooks/useApplyRuleRegistry";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import { applyDutyPlan } from "@/data-access/schedule.repository";
import { RATING_GROUPS, type GroupNum } from "@/lib/supervisorAvailability";
import type { CoverOption, SecondDuty } from "@/lib/compliance/ladder";
import { validateBasket } from "@/lib/compliance/basket";
import { describeImpact } from "@/lib/compliance/manpower";
import { originLabel } from "@/lib/compliance/rosterState";
import { useCoverBasket } from "@/hooks/useCoverBasket";
import { CoverBasket } from "@/components/availability/CoverBasket";
import { DayManpowerPanel } from "@/components/availability/DayManpowerPanel";
import { PlanImpactTable, SafetyMarginBadge } from "@/components/availability/PlanImpactTable";
import {
  findAvailability,
  scanBreaches,
  shiftLabel,
  type RatingFilter,
  type ShiftBreach,
  type ShiftCode,
} from "@/lib/availabilityEngine";

const SHIFT_OPTIONS: ShiftCode[] = ["M", "A", "N"];
const RATING_GROUP_NUMS = Object.keys(RATING_GROUPS).map(Number) as GroupNum[];
const SHIFT_ORDER: Record<ShiftCode, number> = { M: 0, A: 1, N: 2 };

/**
 * Rules reach up to 29 days either side of a change (the trailing 30-day cap), and a
 * four-day cycle changes dates through D+3. Anything narrower silently disables the
 * cumulative gates, because absent dates count as zero hours.
 */
const VALIDATION_RADIUS_DAYS = 32;

/**
 * Gap rows shown before the "Manpower gaps" card is expanded. A 14-day scan can run
 * to dozens of rows on a short-staffed roster, and a supervisor opening the finder
 * needs to see there IS a problem, not read the whole worklist before doing anything
 * else — the card starts collapsed and this is what stays visible either way.
 */
const BREACH_PREVIEW_COUNT = 3;

/** Short on the day: 3+ below minimum is critical, 1–2 is a lighter "watch". */
function breachSeverity(deficit: number): "critical" | "watch" {
  return deficit >= 3 ? "critical" : "watch";
}

/** Friendly date heading: "Today", "Tomorrow", else "Mon · 23 Jun". */
function friendlyDateLabel(iso: string): string {
  const d = parseISO(iso);
  if (isToday(d)) return "Today";
  if (isTomorrow(d)) return "Tomorrow";
  return format(d, "EEE · d MMM");
}

/** The duty-code changes a plan makes, e.g. "11 Mar: N → M". */
function MutationTrail({ option }: { option: CoverOption }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {option.mutations.map((m) => (
        <span
          key={`${m.date}-${m.to}`}
          className="inline-flex items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 text-xs"
        >
          <span className="text-muted-foreground">{format(parseISO(m.date), "d MMM")}</span>
          <span className="font-medium">{m.from ?? "—"}</span>
          <ArrowRight className="h-3 w-3 text-muted-foreground" />
          <span className="font-semibold">{m.to}</span>
        </span>
      ))}
    </div>
  );
}

/** The rotation counters behind an option's fairness position. */
function RotationLoad({ option }: { option: CoverOption }) {
  const f = option.fairness;
  const parts = [
    { label: "exchanges", year: f.exchangesYear, month: f.exchangesMonth },
    { label: "extra duties", year: f.opeYear, month: f.opeMonth },
    { label: "night-breaks", year: f.nightBreaksYear, month: f.nightBreaksMonth },
  ].filter((p) => p.year > 0);

  if (parts.length === 0) {
    return <span className="text-xs text-muted-foreground">No duty changes asked of them this year</span>;
  }

  return (
    <span className="text-xs text-muted-foreground">
      This year:{" "}
      {parts
        .map((p) => `${p.year} ${p.label}${p.month > 0 ? ` (${p.month} this month)` : ""}`)
        .join(" · ")}
    </span>
  );
}

/** Warnings and exempted rules, in the shared wording used for blocked options too. */
function WarningList({ entries }: { entries: CoverOption["warnings"] }) {
  if (entries.length === 0) return null;
  return (
    <ul className="space-y-0.5 text-sm">
      {entries.map((w, i) => (
        <li
          key={i}
          className={cn(
            "flex items-start gap-1.5",
            // An exempted rule is reported for visibility but is not a breach —
            // colouring it like one would train supervisors to ignore warnings.
            w.exemption ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400",
          )}
        >
          {w.exemption ? (
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <span>
            <span className="font-medium">{w.title}</span> — {w.reason}
            {w.regulatoryRef && <span className="opacity-70"> ({w.regulatoryRef})</span>}
            {w.exemption && (
              <span className="opacity-70">
                {" "}
                · exempted by {w.exemption.authority}, {w.exemption.reference}
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Where the controller is coming from and what they end up rostered as. */
function DutyTransition({ option }: { option: CoverOption }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded border bg-muted/40 px-1.5 py-0.5 text-xs">
      <span className="text-muted-foreground">{originLabel(option.currentDutyCode)}</span>
      <span className="font-mono">{option.currentDutyCode ?? "—"}</span>
      <ArrowRight className="h-3 w-3 text-muted-foreground" />
      <span className="font-mono font-semibold">{option.targetDutyCode}</span>
    </span>
  );
}

function OptionRow({
  option,
  onStage,
  onApply,
  applying,
  staged,
}: {
  option: CoverOption;
  onStage: (o: CoverOption) => void;
  /** Only offered while nothing is staged — see the note on the buttons below. */
  onApply: ((o: CoverOption) => void) | null;
  applying: boolean;
  staged: boolean;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{option.name}</span>
          {option.rating && <Badge variant="outline">{option.rating}</Badge>}
          {option.team && <Badge variant="outline">Team {option.team}</Badge>}
          {option.createsOpe && (
            <Badge className="border-violet-500/40 bg-violet-500/15 text-violet-700 hover:bg-violet-500/15 dark:text-violet-300">
              Extra duty (OPE)
            </Badge>
          )}
          <SafetyMarginBadge impact={option.impact} />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {option.mutations.length > 1 ? <MutationTrail option={option} /> : <DutyTransition option={option} />}
        </div>

        {option.rationale !== option.strategyLabel && <p className="text-sm text-muted-foreground">{option.rationale}</p>}

        <WarningList entries={option.warnings} />

        <div className="space-y-1 rounded-md border bg-muted/20 p-2">
          <span className="text-xs font-medium text-muted-foreground">
            Manpower effect — each rating group against its own minimum
          </span>
          <PlanImpactTable impact={option.impact} />
        </div>

        <RotationLoad option={option} />
      </div>

      <div className="flex shrink-0 flex-col items-stretch gap-1.5 self-start">
        <Button size="sm" onClick={() => onStage(option)} disabled={staged}>
          <Plus className="mr-1 h-3.5 w-3.5" />
          {staged ? "Staged" : "Stage"}
        </Button>
        {/*
          "Apply now" disappears once anything is staged. This option was gated
          against the roster WITH those staged picks in it, so writing it on its own
          would be checking one plan and applying another — a staged pick that adds
          to a shift can be what made this one look affordable.
        */}
        {onApply && (
          <Button size="sm" variant="outline" onClick={() => onApply(option)} disabled={applying}>
            {applying ? (
              <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
            )}
            Apply now
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * One manpower gap. Used in three places: the collapsed preview, where nothing else
 * says which day it is; the expanded day-grouped list, where a section header
 * already does (`showDate={false}`); and as the inert "teaser" row blurred out
 * beneath the collapsed preview (`interactive={false}`) — hence the two flags
 * rather than three near-identical rows.
 */
function BreachRow({
  breach,
  onClick,
  showDate = true,
  interactive = true,
}: {
  breach: ShiftBreach;
  onClick: (b: ShiftBreach) => void;
  showDate?: boolean;
  interactive?: boolean;
}) {
  const critical = breachSeverity(breach.deficit) === "critical";
  return (
    <button
      type="button"
      tabIndex={interactive ? 0 : -1}
      aria-hidden={interactive ? undefined : true}
      onClick={interactive ? () => onClick(breach) : undefined}
      className={cn(
        "group flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors",
        critical
          ? "border-rose-500/40 bg-rose-500/5 hover:bg-rose-500/15"
          : "border-amber-500/40 bg-amber-500/5 hover:bg-amber-500/15",
        !interactive && "pointer-events-none select-none",
      )}
    >
      <span className="flex items-center gap-2.5">
        <span
          className={cn("mt-0.5 h-2.5 w-2.5 shrink-0 rounded-full", critical ? "bg-rose-500" : "bg-amber-500")}
          aria-hidden
        />
        <span className="space-y-0.5">
          <span className="block text-sm font-medium">
            {showDate && <>{friendlyDateLabel(breach.date)} · </>}
            {shiftLabel(breach.shift)} · {breach.label}
          </span>
          <span className="block text-xs text-muted-foreground">
            {breach.available} of {breach.required} on duty —{" "}
            <span className={critical ? "font-medium text-rose-700 dark:text-rose-300" : "font-medium text-amber-700 dark:text-amber-300"}>
              need {breach.deficit} more
            </span>
          </span>
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground group-hover:text-foreground">
        Find cover
        <ChevronRight className="h-3.5 w-3.5" />
      </span>
    </button>
  );
}

export default function AvailabilityFinder() {
  const searchCard = useRef<HTMLDivElement>(null);
  const [date, setDate] = useState<Date>(new Date());
  const [shift, setShift] = useState<ShiftCode>("N");
  const [rating, setRating] = useState<RatingFilter>("ALL");
  const [secondDuty, setSecondDuty] = useState<SecondDuty>("AUTO");
  const [query, setQuery] = useState<{ date: string; shift: ShiftCode; rating: RatingFilter; secondDuty: SecondDuty } | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<number[]>([]);
  const [showBlocked, setShowBlocked] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [breachesExpanded, setBreachesExpanded] = useState(false);

  // Wide enough that the 7-day and 30-day caps and the consecutive-day rules see
  // real history. The previous D-2 … D+1 window made all three unfireable.
  const windowStart = query
    ? format(subDays(parseISO(query.date), VALIDATION_RADIUS_DAYS), "yyyy-MM-dd")
    : undefined;
  const windowEnd = query
    ? format(addDays(parseISO(query.date), VALIDATION_RADIUS_DAYS), "yyyy-MM-dd")
    : undefined;

  const { data: members, isLoading, isError, error } = useSupervisorScheduleMembers(windowStart, windowEnd, true);
  const { data: history } = useEmployeeHistory(query?.date);

  const overridesToken = useApplyRuleOverrides();
  const registryToken = useApplyRuleRegistry();
  const { user } = useAuth();
  const { toast } = useToast();
  const logDecision = useLogDecision();
  const queryClient = useQueryClient();
  const basket = useCoverBasket();

  // Breach banner: scan today → +14 days for any rating cell below its minimum.
  const breachWindow = useMemo(() => {
    const today = new Date();
    return { start: format(today, "yyyy-MM-dd"), end: format(addDays(today, 14), "yyyy-MM-dd") };
  }, []);
  const { data: breachMembers, isLoading: breachLoading, isError: breachError, refetch: retryScan } = useSupervisorScheduleMembers(
    breachWindow.start,
    breachWindow.end,
    true,
  );
  const breaches = useMemo(() => {
    if (!breachMembers) return [];
    const dates = eachDayOfInterval({
      start: parseISO(breachWindow.start),
      end: parseISO(breachWindow.end),
    }).map((d) => format(d, "yyyy-MM-dd"));
    return scanBreaches(breachMembers, dates);
  }, [breachMembers, breachWindow]);

  const breachesByDate = useMemo(() => {
    const map = new Map<string, ShiftBreach[]>();
    for (const breach of breaches) {
      const list = map.get(breach.date) || [];
      list.push(breach);
      map.set(breach.date, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => SHIFT_ORDER[a.shift] - SHIFT_ORDER[b.shift] || b.deficit - a.deficit);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [breaches]);

  // The same date → shift → deficit ordering as breachesByDate, just not grouped
  // into day sections — what the collapsed card shows before anyone expands it.
  const flatBreaches = useMemo(
    () => breachesByDate.flatMap(([, dateBreaches]) => dateBreaches),
    [breachesByDate],
  );
  const breachPreview = flatBreaches.slice(0, BREACH_PREVIEW_COUNT);
  const hiddenBreachCount = flatBreaches.length - breachPreview.length;
  // The first hidden gap, shown blurred beneath the preview as the "there's more"
  // cue — a real row rather than an empty band, so the blur reads as a cut-off
  // list rather than decoration.
  const nextHiddenBreach = flatBreaches[breachPreview.length];

  const breachSummary = useMemo(() => {
    let critical = 0;
    let watch = 0;
    for (const b of breaches) {
      if (breachSeverity(b.deficit) === "critical") critical += 1;
      else watch += 1;
    }
    return { critical, watch, days: breachesByDate.length };
  }, [breaches, breachesByDate]);

  const result = useMemo(() => {
    if (!query || !members || isError) return null;
    return findAvailability({
      members,
      date: query.date,
      shift: query.shift,
      rating: query.rating,
      secondDuty: query.secondDuty,
      history,
      pending: basket.mutations,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, members, isError, history, basket.mutations, overridesToken, registryToken]);

  // Re-checked against the live roster on every render of the basket, not captured
  // when the picks were made: the whole point is to notice the roster moving.
  const basketValidation = useMemo(
    () => (members && basket.picks.length > 0 ? validateBasket(members, basket.picks) : null),
    [members, basket.picks],
  );

  const stagedIds = useMemo(() => new Set(basket.picks.map((p) => p.id)), [basket.picks]);

  const runSearch = () => {
    setExpandedGroups([]);
    setShowBlocked(false);
    setBreachesExpanded(false);
    setQuery({ date: format(date, "yyyy-MM-dd"), shift, rating, secondDuty });
  };

  const stageOption = (option: CoverOption) => {
    if (!query) return;
    const refusal = basket.add(option, query.date, query.shift);
    if (refusal) toast({ title: "Not staged", description: refusal, variant: "destructive" });
  };

  const commitBasket = async () => {
    if (!members || !query) return;
    await basket.commit(members, query.rating);
  };

  const applyBreach = (breach: ShiftBreach) => {
    const nextRating: RatingFilter = breach.key.startsWith("G")
      ? (Number(breach.key.slice(1)) as GroupNum)
      : "ALL";
    searchCard.current?.scrollIntoView({ block: "start" });
    setDate(parseISO(breach.date));
    setShift(breach.shift);
    setRating(nextRating);
    setExpandedGroups([]);
    setShowBlocked(false);
    setBreachesExpanded(false);
    setSecondDuty("AUTO");
    setQuery({ date: breach.date, shift: breach.shift, rating: nextRating, secondDuty: "AUTO" });
  };

  const applyOption = async (option: CoverOption) => {
    if (!query) return;
    const summary = option.mutations.map((m) => `${m.date}: ${m.from ?? "—"} → ${m.to}`).join(", ");
    const coverage = describeImpact(option.impact);

    // The manpower consequence goes in the confirmation, not just the audit log —
    // the supervisor is signing off on the shift this LEAVES, as much as the one
    // it fills, and that is the half that is easy to forget.
    if (
      !window.confirm(
        `Apply this duty change?\n\n${option.name}\n${summary}\n\nManpower effect:\n${coverage}`,
      )
    ) {
      return;
    }

    setApplyingId(option.id);
    try {
      await applyDutyPlan({ mutations: option.mutations, employeeName: option.name });
      await logDecision.mutateAsync({
        action: "apply_cover_plan",
        actor_id: user?.id ?? null,
        actor_name: user?.email ?? null,
        target_date: query.date,
        shift: query.shift,
        rating: query.rating === "ALL" ? "ALL" : String(query.rating),
        employee_id: option.employeeId,
        employee_name: option.name,
        score: option.rung,
        reason: `${option.strategyLabel} (rung ${option.rung}) — ${summary} · ${coverage}`,
        snapshot: {
          strategy: option.strategy,
          rung: option.rung,
          mutations: option.mutations,
          ledger: option.ledger,
          warnings: option.warnings,
          fairnessLoad: option.fairnessLoad,
          createsOpe: option.createsOpe,
          // The chart arithmetic the decision was made on, so an audit can replay
          // what the source shifts looked like at the moment of the call.
          impact: option.impact,
        },
      });

      // Both the roster and the rotation counters move when a plan lands — an OPE
      // just applied has to be visible the next time this controller is ranked.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["supervisor-schedule-members"] }),
        queryClient.invalidateQueries({ queryKey: ["employee-history"] }),
      ]);
      toast({ title: "Duty change applied", description: `${option.name} — ${summary}` });
    } catch (e) {
      toast({
        title: "Could not apply",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <DashboardLayout role="supervisor">
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Availability Finder</h1>
          <p className="text-muted-foreground">
            Find cover and check how each change affects rest time and staffing across shifts.
          </p>
        </div>

        <Card ref={searchCard} className="scroll-mt-20">
          <CardHeader>
            <CardTitle className="text-lg">Find cover</CardTitle>
            <CardDescription>
              {shift === "N"
                ? "Replace Afternoon with Night for a four-day cycle. Morning → Night → Night off → Clear off. Work Afternoon next, then resume the original roster."
                : "Split a Night and its Night off into two day duties. The first covers your selected shift. Clear off stays in place."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className={cn("grid gap-4 sm:grid-cols-2", shift === "N" ? "lg:grid-cols-4" : "xl:grid-cols-5")}>
              <div className="space-y-2">
                <Label htmlFor="cover-date">Date</Label>
                <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
                  <PopoverTrigger asChild>
                    <Button id="cover-date"
                      variant="outline"
                      className={cn("w-full justify-start text-left font-normal", !date && "text-muted-foreground")}
                    >
                      <CalendarIcon className="mr-2 h-4 w-4" />
                      {format(date, "d MMM yyyy (EEE)")}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <Calendar mode="single" defaultMonth={date} selected={date} onSelect={(d) => { if (d) { setDate(d); setCalendarOpen(false); } }} initialFocus />
                  </PopoverContent>
                </Popover>
              </div>

              <div className="space-y-2">
                <Label htmlFor="cover-shift">Shift</Label>
                <Select value={shift} onValueChange={(v) => setShift(v as ShiftCode)}>
                  <SelectTrigger id="cover-shift">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SHIFT_OPTIONS.map((s) => (
                      <SelectItem key={s} value={s}>
                        {shiftLabel(s)} ({s})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="cover-rating">Rating</Label>
                <Select value={String(rating)} onValueChange={(v) => setRating(v === "ALL" ? "ALL" : (Number(v) as GroupNum))}>
                  <SelectTrigger id="cover-rating">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All ratings</SelectItem>
                    {RATING_GROUP_NUMS.map((g) => (
                      <SelectItem key={g} value={String(g)}>
                        {RATING_GROUPS[g].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {shift !== "N" && (
                <div className="space-y-2">
                  <Label htmlFor="second-duty">Day 2 of night split</Label>
                  <Select value={secondDuty} onValueChange={(v) => setSecondDuty(v as SecondDuty)}>
                    <SelectTrigger id="second-duty"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="AUTO">Auto · prioritise gaps</SelectItem>
                      <SelectItem value="M">Morning (M)</SelectItem>
                      <SelectItem value="A">Afternoon (A)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="flex items-end">
                <Button className="w-full" onClick={runSearch}>
                  <Search className="mr-2 h-4 w-4" />
                  Find available
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/*
          Above the results, not below them: the staged picks are the premise every
          suggestion underneath is now being judged against, so they have to be read
          first.
        */}
        <CoverBasket
          picks={basket.picks}
          validation={basketValidation}
          committing={basket.committing}
          onRemove={basket.remove}
          onClear={basket.clear}
          onCommit={commitBasket}
        />

        {query && isLoading && (
          <Card>
            <CardContent className="space-y-3 py-6">
              <Skeleton className="h-6 w-1/3" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </CardContent>
          </Card>
        )}

        {query && isError && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>Could not load roster data</AlertTitle>
            <AlertDescription>{error instanceof Error ? error.message : "Unknown error"}</AlertDescription>
          </Alert>
        )}

        {result && (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Badge variant="secondary">{format(parseISO(result.date), "d MMM yyyy (EEE)")}</Badge>
              <Badge variant="secondary">{shiftLabel(result.shift)} shift</Badge>
              <Badge variant="secondary">{result.ratingLabel}</Badge>
              {result.shift !== "N" && query && (
                <Badge variant="outline">Split day 2 · {query.secondDuty === "AUTO" ? "Auto" : shiftLabel(query.secondDuty)}</Badge>
              )}
              <span className="inline-flex items-center gap-1">
                <Users className="h-3.5 w-3.5" />
                {result.meta.poolSize} with this rating
              </span>
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Manpower on {format(parseISO(result.date), "d MMM yyyy (EEE)")}
                </CardTitle>
                <CardDescription>
                  Compare staffing with the minimum for each rating group. Staged changes appear in the projection.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <DayManpowerPanel
                  day={result.dayManpower}
                  projected={result.projectedManpower}
                  focusShift={result.shift}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <ShieldCheck className="h-5 w-5 text-emerald-600" />
                  Ways to cover this shift ({result.options.length})
                </CardTitle>
                <CardDescription>
                  Recommended options appear first. Stage changes to review them together before applying.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                {result.options.length === 0 && (
                  <Alert>
                    <Info className="h-4 w-4" />
                    <AlertTitle>No rule-safe way to cover this</AlertTitle>
                    <AlertDescription>
                      {result.blocked.length
                        ? "Open the blocked list below to see which duty limits or staffing minimums apply."
                        : "No other eligible staff were found. Check the published roster or try a different rating."}
                    </AlertDescription>
                  </Alert>
                )}

                {result.rungs.map((group) => (
                  <div key={group.rung} className="space-y-2">
                    <div className="flex items-baseline gap-2">
                      <Badge variant="default">Option {group.rung}</Badge>
                      <span className="text-sm font-semibold">{group.label}</span>
                      <span className="text-xs text-muted-foreground">
                        {group.options.length} {group.options.length === 1 ? "person" : "people"}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {(expandedGroups.includes(group.rung) ? group.options : group.options.slice(0, 4)).map((option) => (
                        <OptionRow
                          key={option.id}
                          option={option}
                          onStage={stageOption}
                          onApply={basket.picks.length === 0 ? applyOption : null}
                          applying={applyingId === option.id}
                          staged={stagedIds.has(option.id)}
                        />
                      ))}
                      {group.options.length > 4 && (
                        <Button variant="outline" size="sm" aria-expanded={expandedGroups.includes(group.rung)}
                          onClick={() => setExpandedGroups((groups) => groups.includes(group.rung)
                            ? groups.filter((rung) => rung !== group.rung)
                            : [...groups, group.rung])}>
                          {expandedGroups.includes(group.rung) ? "Show fewer" : `Show all ${group.options.length} people`}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            {result.alreadyCovering.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">On this shift ({result.alreadyCovering.length})</CardTitle>
                  <CardDescription>
                    Rostered here already, plus anyone a staged pick would put here — those
                    are marked, because nothing is written until the basket is applied.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex flex-wrap gap-2">
                    {result.alreadyCovering.map((m) => (
                      <Badge
                        key={m.employeeId}
                        variant={m.staged ? "default" : "secondary"}
                        className={m.staged ? "gap-1" : undefined}
                      >
                        {m.name}
                        {m.team ? ` · ${m.team}` : ""}
                        {m.staged && <span className="opacity-80">· staged</span>}
                      </Badge>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {result.blocked.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">
                    <button className="flex items-center gap-2" aria-expanded={showBlocked} onClick={() => setShowBlocked(!showBlocked)}>
                    <ChevronDown className={cn("h-4 w-4", showBlocked && "rotate-180")} />
                    <AlertTriangle className="h-4 w-4 text-rose-600" />
                    Rule-blocked ({result.blocked.length})
                    </button>
                  </CardTitle>
                  <CardDescription>
                    Options that would break a duty limit or a manpower minimum, with the rule
                    each one fails.
                  </CardDescription>
                </CardHeader>
                {showBlocked && <CardContent className="space-y-2">
                  {result.blocked.map((b) => (
                    <div key={b.id} className="rounded-lg border border-dashed p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{b.name}</span>
                        {b.rating && <Badge variant="outline">{b.rating}</Badge>}
                        {b.team && <Badge variant="outline">Team {b.team}</Badge>}
                        <Badge variant="secondary">{b.strategyLabel}</Badge>
                        {b.createsOpe && (
                          <Badge className="border-violet-500/40 bg-violet-500/15 text-violet-700 hover:bg-violet-500/15 dark:text-violet-300">
                            Extra duty (OPE)
                          </Badge>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {b.mutations.length > 1 ? <MutationTrail option={b} /> : <DutyTransition option={b} />}
                      </div>
                      <ul className="mt-1.5 space-y-0.5 text-sm text-rose-700 dark:text-rose-400">
                        {b.blockingFailures.map((f, i) => (
                          <li key={i} className="flex items-start gap-1.5">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>
                              <span className="font-medium">{f.title}</span> — {f.reason}
                              {f.regulatoryRef && (
                                <span className="text-muted-foreground"> ({f.regulatoryRef})</span>
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                      {b.impact.releases.length > 0 && (
                        <div className="mt-1.5 space-y-1 rounded-md border bg-muted/20 p-2">
                          <span className="text-xs font-medium text-muted-foreground">
                            Manpower effect
                          </span>
                          <PlanImpactTable impact={b.impact} />
                        </div>
                      )}
                    </div>
                  ))}
                </CardContent>}
              </Card>
            )}
          </>
        )}
        {breachError ? (
          <Alert variant="destructive">
            <AlertTitle>Could not check staffing gaps</AlertTitle>
            <AlertDescription>
              You can still search for cover. <Button variant="link" onClick={() => retryScan()}>Retry scan</Button>
            </AlertDescription>
          </Alert>
        ) : breachLoading ? (
          <Card>
            <CardContent className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Scanning {format(parseISO(breachWindow.start), "d MMM")} – {format(parseISO(breachWindow.end), "d MMM")} for manpower breaches…
            </CardContent>
          </Card>
        ) : breaches.length === 0 ? (
          <Alert className="border-emerald-500/30 bg-emerald-500/5">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <AlertTitle>No manpower breaches</AlertTitle>
            <AlertDescription>
              No gaps found on published shifts across {format(parseISO(breachWindow.start), "d MMM")} – {format(parseISO(breachWindow.end), "d MMM yyyy")}.
            </AlertDescription>
          </Alert>
        ) : (
          <Card className="border-rose-500/40 bg-rose-500/[0.03]">
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-x-2 gap-y-1 text-lg">
                <AlertTriangle className="h-5 w-5 shrink-0 text-rose-600" />
                <span>Manpower gaps in the next 14 days</span>
                <span className="flex items-center gap-1.5">
                  {breachSummary.critical > 0 && (
                    <Badge variant="destructive">{breachSummary.critical} critical</Badge>
                  )}
                  {breachSummary.watch > 0 && (
                    <Badge className="border-amber-500/40 bg-amber-500/15 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300">
                      {breachSummary.watch} to watch
                    </Badge>
                  )}
                </span>
              </CardTitle>
              <CardDescription>
                {breachSummary.days} {breachSummary.days === 1 ? "day has" : "days have"} a rating group below its daily
                minimum. Tap any gap to see who can cover it.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Collapsible open={breachesExpanded} onOpenChange={setBreachesExpanded}>
                {/*
                  Collapsed: the top few gaps in full, then one real (but inert and
                  blurred) row underneath as a "there's more" cue, with the expand
                  control sitting right on top of it — a supervisor should be able to
                  tell at a glance that the list is cut off, not just that a button
                  exists somewhere below.
                  Expanded: the original day-by-day breakdown, swapped in rather than
                  layered underneath, so nothing is ever shown twice.
                */}
                {!breachesExpanded && (
                  <div className="space-y-2">
                    {breachPreview.map((b) => (
                      <BreachRow key={`${b.date}-${b.shift}-${b.key}`} breach={b} onClick={applyBreach} />
                    ))}

                    {hiddenBreachCount > 0 && nextHiddenBreach && (
                      <div className="relative overflow-hidden rounded-lg">
                        <BreachRow breach={nextHiddenBreach} onClick={applyBreach} interactive={false} />
                        <CollapsibleTrigger asChild>
                          <button
                            type="button"
                            // A tint matching the card (bg-background) read as barely-there
                            // frosting in the rose-tinted card background. Inverting it —
                            // dark scrim on the light theme, light scrim on the dark theme —
                            // is what actually reads as glass over content rather than a
                            // faint colour shift.
                            className="group absolute inset-0 flex items-center justify-center rounded-lg bg-slate-950/10 backdrop-blur-sm transition-colors hover:bg-slate-950/[0.15] dark:bg-white/10 dark:hover:bg-white/[0.15]"
                          >
                            <span className="flex items-center gap-1.5 rounded-full border bg-background px-3 py-1 text-xs font-medium text-muted-foreground shadow-sm group-hover:text-foreground">
                              Show all {flatBreaches.length} gaps across {breachSummary.days}{" "}
                              {breachSummary.days === 1 ? "day" : "days"}
                              <ChevronDown className="h-3.5 w-3.5" />
                            </span>
                          </button>
                        </CollapsibleTrigger>
                      </div>
                    )}
                  </div>
                )}

                <CollapsibleContent className="space-y-4">
                  {breachesByDate.map(([breachDate, dateBreaches]) => (
                    <div key={breachDate} className="space-y-2">
                      <div className="flex items-baseline gap-2">
                        <span className="text-sm font-semibold">{friendlyDateLabel(breachDate)}</span>
                        <span className="text-xs text-muted-foreground">
                          {format(parseISO(breachDate), "d MMM yyyy")} · {dateBreaches.length}{" "}
                          {dateBreaches.length === 1 ? "gap" : "gaps"}
                        </span>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {dateBreaches.map((b) => (
                          <BreachRow
                            key={`${b.date}-${b.shift}-${b.key}`}
                            breach={b}
                            onClick={applyBreach}
                            showDate={false}
                          />
                        ))}
                      </div>
                    </div>
                  ))}

                  <CollapsibleTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-auto gap-1 px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                    >
                      Show fewer
                      <ChevronDown className="h-3.5 w-3.5 rotate-180 transition-transform" />
                    </Button>
                  </CollapsibleTrigger>
                </CollapsibleContent>
              </Collapsible>
            </CardContent>
          </Card>
        )}
      </div>
    </DashboardLayout>
  );
}
