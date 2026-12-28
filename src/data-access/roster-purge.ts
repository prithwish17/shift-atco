import { supabase } from "@/integrations/supabase/client";

const batchDays = 7;

/** The end of the batch starting at `date`, never past the cutoff. */
export function batchEnd(date: string, cutoff: string) {
  const start = Date.parse(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(start)) return null;
  const end = new Date(start + batchDays * 86_400_000).toISOString().slice(0, 10);
  return end < cutoff ? end : cutoff;
}

/**
 * Deletes roster rows dated before `cutoff`, a week at a time.
 *
 * Row-level security checks the caller's role on every row, so deleting months
 * of rosters in one request exceeds the database's 8-second limit and is
 * cancelled as a whole. Finished weeks stay deleted if a later one fails.
 */
export async function purgeRosters(cutoff: string, onProgress?: (deleted: number) => void) {
  let deleted = 0;
  for (;;) {
    const { data, error } = await supabase.from("rosters").select("date")
      .lt("date", cutoff).order("date").limit(1);
    if (error) throw new Error(error.message);
    const oldest = data[0]?.date;
    if (oldest === undefined) return deleted;

    const end = batchEnd(oldest, cutoff);
    const batch = supabase.from("rosters").delete({ count: "exact" });
    // Legacy dates in another format sort before the cutoff but have no week.
    const result = await (end ? batch.gte("date", oldest).lt("date", end) : batch.eq("date", oldest));
    if (result.error) throw new Error(result.error.message);
    // The rows are visible but were not deleted, so the database refused.
    if (!result.count) throw new Error("The database did not allow the deletion. Sign out, sign in again as an administrator and retry.");
    deleted += result.count;
    onProgress?.(deleted);
  }
}
