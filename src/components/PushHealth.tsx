import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { getEventTypeLabel } from "@/hooks/useNotificationPreferences";
import { supabase } from "@/integrations/supabase/client";
import { pushProblems, type PushHealthReport } from "@/lib/pushHealth";

const time = (value: string) =>
  new Date(value).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function PushHealth() {
  const health = useQuery({
    queryKey: ["push-health"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("push_health");
      if (error) throw error;
      return data as unknown as PushHealthReport;
    },
    refetchInterval: 60_000,
  });

  if (health.isLoading) return <p>Checking the sender…</p>;
  if (health.isError || !health.data) return <p role="alert">Could not check the sender.</p>;

  const { unconfirmed, waiting } = health.data;
  const problems = pushProblems(health.data);
  return (
    <div className="space-y-4">
      <Alert variant={problems.length ? "destructive" : "default"}>
        {problems.length ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
        <AlertTitle>{problems.length ? "Sending needs attention" : "Sender is running"}</AlertTitle>
        <AlertDescription>
          {problems.length
            ? <ul className="list-disc pl-4">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
            : waiting
            ? `${waiting} waiting to be sent or retried.`
            : "Nothing is waiting."}
        </AlertDescription>
      </Alert>

      <div>
        <h3 className="font-semibold">Important messages nobody has confirmed</h3>
        <p className="text-xs text-muted-foreground">
          Duty, leave, OPE, BA test and expired-license messages from the last 7 days that no device has reported
          showing and that are unread in the app. Tell these people directly if it matters.
        </p>
        {!unconfirmed.length
          ? <p className="pt-2 text-sm text-muted-foreground">None.</p>
          : (
            <ul className="divide-y">
              {unconfirmed.map((item) => (
                <li key={item.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                  <span>{item.recipient || "Unknown user"} · {getEventTypeLabel(item.category)}</span>
                  <span className="text-xs text-muted-foreground">
                    {time(item.created_at)} · {item.accepted ? "Sent, not confirmed" : "Not sent"}
                  </span>
                </li>
              ))}
            </ul>
          )}
      </div>
    </div>
  );
}
