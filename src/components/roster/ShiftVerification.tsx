import { memo, useEffect, useMemo, useState } from "react";
import { useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, MessageCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { toShiftCode, type ShiftCode } from "@/lib/shiftRoster";
import {
  canCompare,
  describeVerification,
  isStale,
  verificationErrorMessage,
  verificationPollInterval,
  type OpenQuestion,
  type VerificationAnswer,
  type VerificationResult,
  type VerificationTone,
} from "@/lib/shiftVerification";
import type { RosterEntry } from "@/hooks/useRosters";

interface Props {
  date: string;
  shift: ShiftCode;
  userId: string;
  /** The day's rows exactly as stored; the RPC compares them with the database. */
  rows: RosterEntry[];
}

const BOX: Record<VerificationTone, string> = {
  neutral: "border-border bg-muted/35",
  good: "border-emerald-500/30 bg-emerald-500/5",
  warn: "border-amber-400/50 bg-amber-500/10",
  danger: "border-destructive/40 bg-destructive/5",
};
const ICON: Record<VerificationTone, string> = {
  neutral: "text-muted-foreground",
  good: "text-emerald-600",
  warn: "text-amber-600",
  danger: "text-destructive",
};
const TEXT: Record<VerificationTone, string> = {
  neutral: "",
  good: "",
  warn: "font-medium text-amber-700 dark:text-amber-400",
  danger: "font-medium text-destructive",
};
const ACTION =
  "min-h-9 rounded-lg px-2.5 text-xs font-semibold sm:min-h-8 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function ShiftVerification({ date, shift, userId, rows }: Props) {
  const client = useQueryClient();
  const seen = useMemo(
    () =>
      rows
        .filter((r) => toShiftCode(r.shift) === shift)
        .map((r) => [r.team, r.unit, r.employee_name, r.position, r.cell_range ?? null]),
    [rows, shift],
  );
  const key = ["shift-verification", userId, date, shift, seen];
  const [open, setOpen] = useState<OpenQuestion>(null);

  async function request(answer?: VerificationAnswer | "undo") {
    const { data, error } = await supabase.rpc("shift_verification", {
      p_date: date,
      p_shift: shift,
      p_seen: seen,
      p_answer: answer,
    });
    if (error) throw error;
    return data as unknown as VerificationResult;
  }

  const query = useQuery({
    queryKey: key,
    queryFn: () => request(),
    retry: 1,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchInterval: ({ state }) => verificationPollInterval(state.data),
  });
  const save = useMutation({
    mutationFn: request,
    // The roster can be refetched while an answer is on its way, which changes
    // `key`; the result belongs to the rows it was sent with.
    onMutate: async () => {
      await client.cancelQueries({ queryKey: key, exact: true });
      return { key };
    },
    onSuccess: async (result, _answer, context) => {
      await client.cancelQueries({ queryKey: context.key, exact: true });
      client.setQueryData(context.key, result);
      setOpen(null);
    },
  });

  const data = query.data;
  const stale = isStale(data);
  const refreshingRoster = useIsFetching({ queryKey: ["shift-roster", date] }) > 0;
  // Every stale reply fetches the roster again, not just the first: a sync still
  // in progress can leave the refetched rows behind too.
  useEffect(() => {
    if (stale) void client.invalidateQueries({ queryKey: ["shift-roster", date] });
  }, [client, date, stale, query.dataUpdatedAt]);

  const unavailable = query.isError && !data;
  if (unavailable || stale) {
    const busy = query.isFetching || refreshingRoster;
    return (
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span role="status">
          {stale
            ? busy
              ? "Roster updated · Loading the latest version…"
              : "Roster is being updated · Check WhatsApp"
            : "Verification unavailable · Check WhatsApp"}
        </span>
        <button
          type="button"
          disabled={busy}
          className={cn(ACTION, "underline")}
          onClick={() => {
            if (stale) void client.invalidateQueries({ queryKey: ["shift-roster", date] });
            void query.refetch();
          }}
        >
          Retry
        </button>
      </div>
    );
  }
  // Closed for this shift, or the first answer has not arrived.
  if (!data) return null;

  const { mode, tone, title, detail } = describeVerification(data, open);
  const Icon = tone === "good" ? CheckCircle2 : tone === "neutral" ? MessageCircle : AlertTriangle;
  const problem = save.isError
    ? verificationErrorMessage(save.error)
    : isStale(save.data)
      ? "The roster changed before your answer was saved. Please answer again."
      : null;
  const alert = problem && (
    <p role="alert" className="text-xs text-destructive">
      {problem}
    </p>
  );
  const vote = (answer: VerificationAnswer | "undo") => save.mutate(answer);

  if (mode === "answered" || mode === "read") {
    const link =
      "rounded px-1.5 py-1.5 font-semibold hover:underline disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
    return (
      <div className="px-1">
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Icon aria-hidden className={cn("size-3.5 shrink-0", ICON[tone])} />
          <p aria-live="polite" className={cn("min-w-0 flex-1", TEXT[tone])}>
            {title}
          </p>
          {mode === "answered" && (
            <div className="flex shrink-0 items-center">
              <button
                type="button"
                disabled={save.isPending}
                className={cn(link, "text-primary")}
                onClick={() => setOpen(canCompare(data) ? "compare" : "ask")}
              >
                {canCompare(data) ? "Compare" : data.mine ? "Change" : "Report"}
              </button>
              {data.mine && (
                <button type="button" disabled={save.isPending} className={link} onClick={() => vote("undo")}>
                  Undo
                </button>
              )}
            </div>
          )}
        </div>
        {alert}
      </div>
    );
  }

  const compare = mode === "compare";
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border px-3 py-2",
        BOX[tone],
      )}
    >
      <div className="flex min-w-0 flex-1 basis-[180px] items-center gap-2.5">
        <Icon aria-hidden className={cn("hidden size-4 shrink-0 sm:block", ICON[tone])} />
        <div className="min-w-0">
          <div aria-live="polite">
            <p className="text-[13px] font-semibold leading-5">{title}</p>
            <p className="text-xs text-muted-foreground">{detail}</p>
          </div>
          {alert}
        </div>
      </div>
      <fieldset
        disabled={save.isPending}
        aria-label={title}
        aria-busy={save.isPending}
        className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5 disabled:opacity-60"
      >
        <button
          type="button"
          className={cn(ACTION, "bg-primary text-primary-foreground hover:bg-primary/90")}
          onClick={() => vote(compare ? "match" : "published")}
        >
          {compare ? "It matches" : "Yes"}
        </button>
        <button
          type="button"
          className={cn(ACTION, "border bg-background hover:bg-muted")}
          onClick={() => vote(compare ? "different" : "pending")}
        >
          {compare ? "It’s different" : "Not yet"}
        </button>
        {open && (
          <button
            type="button"
            className={cn(ACTION, "text-muted-foreground hover:text-foreground")}
            onClick={() => setOpen(null)}
          >
            Cancel
          </button>
        )}
      </fieldset>
    </div>
  );
}

// The page re-renders on every search keystroke; none of that concerns this bar.
export default memo(ShiftVerification);
