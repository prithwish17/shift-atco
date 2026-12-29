export interface PushHealthReport {
  worker_last_run: string | null;
  oldest_due: string | null;
  waiting: number;
  unwritten: number;
  config_error: string | null;
  duty_check_last_run: string | null;
  duty_check_error: string | null;
  unconfirmed: { id: string; recipient: string | null; category: string; created_at: string; accepted: boolean }[];
}

const minutesSince = (value: string, now: number) => Math.floor((now - Date.parse(value)) / 60_000);

export function pushProblems(report: PushHealthReport, now = Date.now()): string[] {
  const problems: string[] = [];
  // The worker runs at least every 30 minutes, even with nothing to send.
  if (!report.worker_last_run) problems.push("The sender has never run. Check the cron job.");
  else if (minutesSince(report.worker_last_run, now) > 40) {
    problems.push(`The sender last ran ${minutesSince(report.worker_last_run, now)} minutes ago. Check the cron job.`);
  }
  if (report.oldest_due && minutesSince(report.oldest_due, now) > 10) {
    problems.push(`A message has been waiting ${minutesSince(report.oldest_due, now)} minutes to be sent.`);
  }
  if (report.config_error) problems.push(report.config_error);
  // Runs every evening from 18:00 to 22:00 IST.
  if (report.duty_check_error) problems.push(`The duty reminders failed: ${report.duty_check_error}`);
  else if (!report.duty_check_last_run || minutesSince(report.duty_check_last_run, now) > 24 * 60) {
    problems.push("The duty reminders are not running. Check the send-duty-reminders cron job.");
  }
  if (report.unwritten) problems.push(`${report.unwritten} notification(s) could not be saved.`);
  return problems;
}
