import { useMemo } from "react";
import { addMonths, format, parseISO, startOfMonth } from "date-fns";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  FIRST_HALF_LAST_DAY,
  type MonthVisibility,
  monthKey,
  usePublishRosterMonth,
  useRosterPublications,
  useRosterVisibility,
  useUnpublishRosterMonth,
} from "@/hooks/useRosterPublication";

/** How many months past the current one can be released ahead. */
const MONTHS_AHEAD = 2;

type Action = "first_half" | "full" | "unpublish";

interface ActionCopy {
  button: string;
  title: (label: string) => string;
  description: string;
  toast: (label: string) => string;
}

const ACTION_COPY: Record<Action, ActionCopy> = {
  first_half: {
    button: `Publish 1–${FIRST_HALF_LAST_DAY}`,
    title: (label) => `Publish ${label}, 1st–${FIRST_HALF_LAST_DAY}th?`,
    description: `Every employee will see their duties from the 1st to the ${FIRST_HALF_LAST_DAY}th on My Schedule, the dashboard and the shift roster. The rest of the month stays hidden until the full month is published.`,
    toast: (label) => `${label} roster published to employees up to the ${FIRST_HALF_LAST_DAY}th`,
  },
  full: {
    button: "Publish full month",
    title: (label) => `Publish the whole ${label} roster?`,
    description:
      "Every employee will see their duties for the whole month on My Schedule, the dashboard and the shift roster.",
    toast: (label) => `Whole ${label} roster published to employees`,
  },
  unpublish: {
    button: "Unpublish",
    title: (label) => `Hide the ${label} roster?`,
    description: "Employees will stop seeing any of their duties for this month until it is published again.",
    toast: (label) => `${label} roster hidden from employees`,
  },
};

/** Which actions a month offers in each state, the main one first. */
function actionsFor(visibility: MonthVisibility): Action[] {
  if (visibility === "hidden") return ["first_half", "full"];
  if (visibility === "first_half") return ["full", "unpublish"];
  return ["first_half", "unpublish"];
}

/**
 * RosterPublicationCard — lets a supervisor or admin release a future month's
 * roster to employees in two phases: the 1st–15th, then the whole month.
 * Renders nothing for anyone else.
 */
export default function RosterPublicationCard() {
  const { canPublish } = useRosterVisibility();
  const { data: publications = [], isLoading } = useRosterPublications();
  const publish = usePublishRosterMonth();
  const unpublish = useUnpublishRosterMonth();

  const months = useMemo(() => {
    const current = startOfMonth(new Date());
    return Array.from({ length: MONTHS_AHEAD + 1 }, (_, i) => addMonths(current, i));
  }, []);
  const currentKey = monthKey(new Date());

  const byMonth = useMemo(
    () => new Map(publications.map((p) => [p.month.slice(0, 7), p])),
    [publications],
  );

  if (!canPublish) return null;

  const busy = publish.isPending || unpublish.isPending;

  const run = async (month: Date, action: Action) => {
    const label = format(month, "MMMM yyyy");
    try {
      if (action === "unpublish") await unpublish.mutateAsync(month);
      else await publish.mutateAsync({ month, phase: action });
      toast.success(ACTION_COPY[action].toast(label));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update the roster publication");
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Roster publication</CardTitle>
        <CardDescription>
          The employee portal shows the current month in full by default; it can be narrowed to the
          1st–{FIRST_HALF_LAST_DAY}th. A future month is released in two steps: first
          the 1st–{FIRST_HALF_LAST_DAY}th, then the whole month. Until then it stays hidden there, for everyone.
          Supervisor and WSO roster pages always show every month.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {months.map((month) => {
          const key = monthKey(month);
          const row = byMonth.get(key);
          const isCurrent = key === currentKey;
          // The current month is fully visible unless narrowed to 1–15.
          const visibility: MonthVisibility = row ? row.phase : isCurrent ? "full" : "hidden";
          const label = format(month, "MMMM yyyy");
          // For the current month, "unpublish" would hide it; offer 1–15 only,
          // and resetting (removing the row) goes back to the full month.
          const actions = isCurrent
            ? visibility === "full"
              ? (["first_half"] as Action[])
              : (["full"] as Action[])
            : actionsFor(visibility);

          return (
            <div
              key={key}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">
                    {label}
                    {isCurrent && <span className="ml-1 text-xs text-muted-foreground">(current)</span>}
                  </span>
                  {isLoading ? (
                    <Badge variant="outline">Checking…</Badge>
                  ) : visibility === "full" ? (
                    <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-900/30 dark:text-emerald-400">
                      Full month published
                    </Badge>
                  ) : visibility === "first_half" ? (
                    <Badge className="bg-sky-100 text-sky-700 hover:bg-sky-100 dark:bg-sky-900/30 dark:text-sky-400">
                      1–{FIRST_HALF_LAST_DAY} published
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-amber-700 dark:text-amber-400">
                      Not published
                    </Badge>
                  )}
                </div>
                {row && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Since {format(parseISO(row.published_at), "dd MMM yyyy, HH:mm")}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {actions.map((action, index) => {
                  const copy = ACTION_COPY[action];
                  const icon =
                    action === "unpublish" ? (
                      <EyeOff className="mr-2 h-4 w-4" />
                    ) : (
                      <Eye className="mr-2 h-4 w-4" />
                    );
                  // Going from the full month back to the first half hides days too.
                  const button =
                    action === "first_half" && visibility === "full" ? `Back to 1–${FIRST_HALF_LAST_DAY}` : copy.button;
                  const narrowing = action === "first_half" && visibility === "full";
                  const title = narrowing
                    ? `Show only the 1st–${FIRST_HALF_LAST_DAY}th of ${label}?`
                    : copy.title(label);
                  const description = narrowing
                      ? `Employees will stop seeing their duties from the ${FIRST_HALF_LAST_DAY + 1}th to the end of the month until the full month is published again.`
                      : copy.description;

                  return (
                    <AlertDialog key={action}>
                      <AlertDialogTrigger asChild>
                        <Button
                          size="sm"
                          variant={index === 0 && action !== "unpublish" && visibility !== "full" ? "default" : "outline"}
                          disabled={isLoading || busy}
                        >
                          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : icon}
                          {button}
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>{title}</AlertDialogTitle>
                          <AlertDialogDescription>{description}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction onClick={() => run(month, action)}>{button}</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  );
                })}
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
