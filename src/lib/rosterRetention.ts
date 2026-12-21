export const rosterRetentionDays = 14;

// Rosters use Indian calendar dates. IST is UTC+05:30 year-round.
export function rosterCutoff(now = Date.now()) {
  const indiaTime = now + 330 * 60_000;
  return new Date(indiaTime - rosterRetentionDays * 86_400_000).toISOString().slice(0, 10);
}
