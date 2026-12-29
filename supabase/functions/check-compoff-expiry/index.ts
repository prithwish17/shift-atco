import { supabase } from '../_shared/supabase.ts'
import { logApiCall } from '../_shared/logger.ts'
import { dueDays, missedDays, tryNotify } from '../_shared/catchUp.ts'

const JOB_NAME = 'check-compoff-expiry'
const ENDPOINT = '/functions/v1/check-compoff-expiry'

const ALERT_DAYS = [30, 15]

function addDays(date: Date, days: number): string {
  const d = new Date(date)
  d.setDate(d.getDate() + days)
  return d.toISOString().split('T')[0]
}

function formatDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00')
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}

Deno.serve(async (_req) => {
  const start = Date.now()
  let status: 'success' | 'error' = 'success'
  let message = ''
  let total = 0
  let failed = 0

  try {
    const today = new Date()

    const missed = await missedDays(JOB_NAME)
    for (const { threshold, daysLeft: daysAhead } of dueDays(ALERT_DAYS, missed)) {
      const targetDate = addDays(today, daysAhead)

      // comp_off_ledger.employee_id is UUID (auth.users.id)
      const { data: entries, error } = await supabase
        .from('comp_off_ledger')
        .select('id, employee_id, duty_date, expiry_date')
        .eq('status', 'available')
        .eq('expiry_date', targetDate)

      if (error) throw error
      if (!entries?.length) continue

      for (const entry of entries as any[]) {
        if (!entry.employee_id) continue

        const sent = await tryNotify({
          dedupeKey: `compoff_expiry:${entry.id}:${entry.expiry_date}:${threshold}`,
          user_ids: [entry.employee_id],
          title: 'Comp-Off Expiry Alert',
          body: `Your comp-off${entry.duty_date ? ' earned on ' + formatDate(entry.duty_date) : ''} expires in ${daysAhead} days (${formatDate(targetDate)}).`,
          url: '/employee/comp-off',
          category: 'compoff_expiry',
          metadata: {
            duty_date: entry.duty_date,
            expiry_date: entry.expiry_date,
            days_ahead: daysAhead,
          },
        })
        sent ? total++ : failed++
      }
    }

    message = `Sent ${total} comp-off expiry alert(s)`
    if (failed) throw new Error(`${message}; ${failed} failed and will be retried on the next run`)
  } catch (err) {
    status = 'error'
    message = (err as Error).message
    console.error('[check-compoff-expiry]', err)
  }

  await logApiCall({
    endpoint: ENDPOINT,
    status,
    message,
    duration_ms: Date.now() - start,
    triggered_by: 'pg_cron',
    job_name: JOB_NAME,
    records_affected: total,
  })

  return new Response(JSON.stringify({ status, message, total }), {
    headers: { 'Content-Type': 'application/json' },
    status: status === 'error' ? 500 : 200,
  })
})
