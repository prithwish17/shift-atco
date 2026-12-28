import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CheckCircle, RefreshCw, Trash2 } from "lucide-react";
import { Board } from "@/components/dashboard/Board";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { purgeRosters } from "@/data-access/roster-purge";
import { rosterCutoff, rosterRetentionDays } from "@/lib/rosterRetention";

export function RosterPurge() {
  const client = useQueryClient();
  const cutoff = rosterCutoff();
  const [deleted, setDeleted] = useState(0);
  const purge = useMutation({
    mutationFn: (before: string) => {
      setDeleted(0);
      return purgeRosters(before, setDeleted);
    },
    retry: false,
    onSettled: () => client.invalidateQueries({ queryKey: ["rosters"] }),
  });

  return <Board title="Purge Old Roster Data" icon={<Trash2 />}
    iconClass="bg-red-100 text-red-600 dark:bg-red-900/40 dark:text-red-400">
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        This will permanently delete all rows in the <code className="rounded bg-muted px-1 py-0.5 text-xs">rosters</code> table
        with a date before <strong>{cutoff}</strong> (IST). Records on that date are kept.
      </p>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="destructive" disabled={purge.isPending} className="h-auto w-full whitespace-normal sm:w-auto">
            {purge.isPending
              ? <><RefreshCw className="mr-2 h-4 w-4 animate-spin" />Deleting… {deleted.toLocaleString()} rows</>
              : <><Trash2 className="mr-2 h-4 w-4" />Delete Roster Data Older Than {rosterRetentionDays} Days</>}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete roster data before {cutoff}?</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone. Keep this page open until it finishes.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => purge.mutate(cutoff)}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {purge.isSuccess && <p role="status" className="flex items-center gap-1 text-sm text-green-600">
        <CheckCircle className="h-4 w-4 shrink-0" />
        {purge.data ? `Deleted ${purge.data.toLocaleString()} rows (before ${purge.variables})` : `No roster data before ${purge.variables}. Nothing to delete.`}
      </p>}
      {purge.isError && <p role="alert" className="flex items-center gap-1 text-sm text-red-600">
        <AlertCircle className="h-4 w-4 shrink-0" />
        {purge.error.message}{deleted > 0 && ` ${deleted.toLocaleString()} rows were already deleted. Press the button again to continue.`}
      </p>}
    </div>
  </Board>;
}
