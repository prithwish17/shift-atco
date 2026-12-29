import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, MessageCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { toShiftCode, type ShiftCode } from "@/lib/shiftRoster";
import type { RosterEntry } from "@/hooks/useRosters";

type Answer = "pending" | "published" | "match" | "different";
const labels = {
  unknown: "Shift Roster published on WhatsApp?",
  pending: "Reported as not yet published",
  published: "Published · Match unverified",
  verified: "Employees confirm a match",
  disputed: "Possible discrepancy · Check WhatsApp",
  outdated: "May be outdated · Check WhatsApp",
  conflict: "Conflicting reports · Check WhatsApp",
};
const personalStatus: Record<Answer, string> = {
  pending: "You reported it’s not published yet",
  published: "Shift Roster published on WhatsApp",
  match: "You confirmed a match",
  different: labels.disputed,
};

interface Summary {
  state: keyof typeof labels;
  eligible: boolean;
  prompt: boolean;
  compare: boolean;
  published: number;
  issues: number;
  mine: Answer | null;
}
interface Props {
  date: string;
  shift: ShiftCode;
  userId: string;
  rows: RosterEntry[];
}

export default function ShiftVerification({ date, shift, userId, rows }: Props) {
  const client = useQueryClient();
  const seen = useMemo(
    () =>
      rows
        .filter((r) => toShiftCode(r.shift) === shift)
        .map((r) => [r.team, r.unit, r.employee_name, r.position, r.cell_range ?? null]),
    [rows, shift],
  );
  const key = ["shift-verification", userId, date, shift, seen];
  const [editing, setEditing] = useState(false);
  const [skippedRows, setSkippedRows] = useState<RosterEntry[] | null>(null);
  const skip = skippedRows === rows;

  async function request(answer?: Answer | "undo") {
    const { data, error } = await supabase.rpc("shift_verification", {
      p_date: date,
      p_shift: shift,
      p_seen: seen,
      p_answer: answer,
    });
    if (error) throw error;
    return data as unknown as Summary | { stale: true } | null;
  }

  const query = useQuery({
    queryKey: key,
    queryFn: () => request(),
    retry: 1,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchInterval: ({ state: { data } }) => {
      if (!data) return false;
      if ("stale" in data || data.issues || data.state === "conflict") return 30_000;
      if (!data.prompt) return 5 * 60_000;
      return data.state === "verified" ? 2 * 60_000 : 30_000;
    },
  });
  const save = useMutation({
    mutationFn: request,
    onMutate: () => client.cancelQueries({ queryKey: key, exact: true }),
    onSuccess: async (result) => {
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData(key, result);
      setEditing(false);
      setSkippedRows(null);
    },
  });
  const data = query.data;
  const stale = !!data && "stale" in data;
  useEffect(() => {
    if (stale) void client.invalidateQueries({ queryKey: ["shift-roster", date] });
  }, [client, date, stale]);

  if (query.isError || stale)
    return (
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        {stale ? "Roster changed · Refresh to compare" : "Verification unavailable · Check WhatsApp"}
        <button
          className="font-semibold underline"
          onClick={() => {
            void client.invalidateQueries({ queryKey: ["shift-roster", date] });
            void query.refetch();
          }}
        >
          Retry
        </button>
      </div>
    );
  if (!data || "stale" in data) return null;
  const { mine, state, eligible, published, issues } = data;
  const outdated = state === "outdated";
  const warn = issues > 0 || state === "conflict";
  const showPrompt = state === "unknown" || (data.prompt && state !== "verified");
  const ask = eligible && (editing || (!mine && showPrompt));
  const compare = eligible && !editing && mine === "published" && data.compare && !skip;
  const Icon = warn ? AlertTriangle : state === "verified" ? CheckCircle2 : MessageCircle;
  const count = `${published} reported publication${issues ? " · " + issues + (issues === 1 ? " discrepancy" : " discrepancies") : ""}`;
  const explaining = ask || compare;
  const status = state === "unknown" && mine ? personalStatus[mine] : labels[state];
  const mobileCount = !warn && explaining ? `${published} ${ask ? "said yes" : "reported it"}` : count;
  const action =
    "min-h-9 rounded-lg px-2.5 text-xs font-semibold sm:min-h-8 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-ring";
  const vote = (answer: Answer | "undo") => save.mutate(answer);
  return (
    <div
      aria-live="polite"
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-xl border px-3 py-1.5",
        outdated
          ? "border-destructive/40 bg-destructive/5"
          : warn
            ? "border-amber-400/50 bg-amber-500/10"
            : state === "verified"
              ? "border-emerald-500/30 bg-emerald-500/5"
              : "border-border bg-muted/35",
      )}
    >
      <div className="flex min-w-0 flex-1 basis-[220px] items-center gap-2 sm:basis-[240px]">
        <Icon
          aria-hidden
          className={cn(
            "hidden size-4 shrink-0 sm:block",
            outdated
              ? "text-destructive"
              : warn
                ? "text-amber-600"
                : state === "verified"
                  ? "text-emerald-600"
                  : "text-muted-foreground",
          )}
        />
        <div className="min-w-0 text-sm leading-5 sm:text-xs">
          <p className="font-semibold sm:text-[13px]">
            {compare
              ? "Any discrepancies with the published roster?"
              : ask
                ? labels.unknown
                : status}
          </p>
          <p className="text-xs text-muted-foreground empty:hidden">
            {published > 0 && (
              <span className="font-medium">
                <span className="sm:hidden">{mobileCount}</span>
                <span className="hidden sm:inline">{count}</span>
              </span>
            )}
            {published > 0 && explaining && " · "}
            {explaining ? (
              warn ? (
                "Check WhatsApp before relying on this roster."
              ) : (
                <>
                  <span className="sm:hidden">{compare ? "Flag changes." : "Help flag changes."}</span>
                  <span className="hidden sm:inline">Help your team spot outdated assignments.</span>
                </>
              )
            ) : (
              state !== "unknown" && !published && "No publication reports yet"
            )}
          </p>
          {save.isError && (
            <p role="alert" className="text-destructive">
              Not saved. Refresh and try again.
            </p>
          )}
        </div>
      </div>
      {eligible && (
        <fieldset disabled={save.isPending} className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 disabled:opacity-60">
          {ask || compare ? (
            <>
              <button
                className={cn(action, "bg-primary text-primary-foreground hover:bg-primary/90")}
                onClick={() => vote(compare ? "different" : "published")}
              >
                Yes
              </button>
              <button
                className={cn(action, "border bg-background hover:bg-muted")}
                onClick={() => vote(compare ? "match" : "pending")}
              >
                {compare ? "No" : "Not yet"}
              </button>
              {(compare || editing) && (
                <button
                  className={action}
                  onClick={() => {
                    if (compare) setSkippedRows(rows);
                    setEditing(false);
                  }}
                >
                  {compare ? "Skip" : "Cancel"}
                </button>
              )}
            </>
          ) : (
            <>
              <button
                className={cn(action, "text-primary hover:underline")}
                onClick={() => {
                  if (mine === "published" && data.compare && skip) setSkippedRows(null);
                  else setEditing(true);
                }}
              >
                {mine === "published" && data.compare ? "Compare" : mine ? "Change" : "Report"}
              </button>
              {mine && (
                <button
                  className={cn(action, "text-muted-foreground hover:underline")}
                  onClick={() => vote("undo")}
                >
                  Undo
                </button>
              )}
            </>
          )}
        </fieldset>
      )}
    </div>
  );
}
