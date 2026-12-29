import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Send } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { getEventTypeLabel } from "@/hooks/useNotificationPreferences";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

const time = (value: string | null) =>
  value
    ? new Date(value).toLocaleString(undefined, {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
    : "—";

export function PushHistory({ deviceId, team = false }: { deviceId?: string; team?: boolean }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState("");
  const history = useQuery({
    queryKey: ["push-history", user?.id, team, deviceId],
    enabled: !!user && (team || !!deviceId),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("push_history", { team, device_id: deviceId ?? null });
      if (error) throw error;
      return data;
    },
    refetchInterval: testing ? 3000 : team ? 30000 : false,
  });

  async function test() {
    setTesting(true);
    setNotice("Queuing a test for this device…");
    try {
      const { error } = await supabase.functions.invoke("send-notification", {
        body: { testDevice: deviceId },
      });
      if (error) {
        setNotice(
          error.context?.status === 429
            ? "Wait 30 seconds before testing again."
            : "Could not queue the test. Reconnect this device and try again.",
        );
        setTesting(false);
        return;
      }
      setNotice("Test queued. Lock your screen now. The server will send it in about 10 seconds.");
      void qc.invalidateQueries({ queryKey: ["notifications"] });
      void history.refetch();
      window.setTimeout(() => {
        setTesting(false);
        setNotice("");
      }, 30000);
    } catch {
      setTesting(false);
      setNotice("Unable to contact Atcora. Check your connection and try again.");
    }
  }

  const rows = history.data ?? [];
  const latest = rows.find((row) => row.category === "push_test" && row.received_at);
  return (
    <div className="space-y-3">
      {!team && (
        <>
          <Button onClick={test} disabled={testing} className="gap-2">
            <Send className="h-4 w-4" />Send Test Notification
          </Button>
          <p className="text-sm text-muted-foreground" role="status">
            {notice || (latest
              ? "Last test received " + time(latest.received_at)
              : "A test will appear in your inbox and on this device.")}
          </p>
        </>
      )}
      <div className="flex items-center justify-between gap-2 border-t pt-3">
        <h3 className="font-semibold">
          {team ? "Latest 100 device deliveries" : "Recent pushes on this device"}
        </h3>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void history.refetch()}
          disabled={history.isFetching}
        >
          <RefreshCw className="mr-1 h-4 w-4" /> Refresh
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Accepted means the push service took the message. Received means the browser processed it. Opened
        means someone tapped it. A missing receipt leaves delivery unconfirmed.
      </p>
      {history.isError
        ? <p role="alert">Could not load delivery history.</p>
        : history.isLoading
        ? <p>Checking deliveries…</p>
        : !rows.length
        ? <p className="text-sm text-muted-foreground">No push activity yet.</p>
        : (
          <ul className="divide-y">
            {rows.slice(0, team ? 100 : 5).map((row) => (
              <li key={row.id} className="space-y-2 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-medium">
                      {team && (row.recipient || "Unknown user") + " · "}
                      {getEventTypeLabel(row.category)}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {time(row.created_at)} · {row.attempts} {row.attempts === 1 ? "attempt" : "attempts"}
                    </span>
                  </div>
                  <Badge
                    variant={row.received_at
                      ? "default"
                      : row.state === "failed"
                      ? "destructive"
                      : "secondary"}
                    className="capitalize"
                  >
                    {row.opened_at ? "Opened" : row.received_at ? "Received" : row.state}
                  </Badge>
                </div>
                <dl className="grid grid-cols-3 gap-2 text-xs">
                  {([["Accepted", row.accepted_at], ["Received", row.received_at], [
                    "Opened",
                    row.opened_at,
                  ]] as const).map(([label, stamp]) => (
                    <div key={label}>
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd>{time(stamp)}</dd>
                    </div>
                  ))}
                </dl>
                {row.last_error && !row.received_at && (
                  <p className="text-xs text-destructive">{row.last_error}</p>
                )}
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}
