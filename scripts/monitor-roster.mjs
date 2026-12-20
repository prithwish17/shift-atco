// Run with node --env-file=.env scripts/monitor-roster.mjs.
// Network TX includes internal traffic and excludes some services. It is
// useful for detecting spikes, never for calculating the billing allowance.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

const url = process.env.SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
const project = readFileSync('supabase/.temp/project-ref', 'utf8').trim()
if (!key || url?.replace(/\/$/, '') !== `https://${project}.supabase.co`) throw Error('Check linked project and .env')
const response = await fetch(new URL('/customer/v1/privileged/metrics', url), {
  headers: { Authorization: 'Basic ' + Buffer.from('service_role:' + key).toString('base64') },
  redirect: 'error', signal: AbortSignal.timeout(20000)
})
if (!response.ok) throw Error(`Metrics HTTP ${response.status}`)
const metrics = (await response.text()).split('\n')
function metric(name, label) {
  const lines = metrics.filter(line => line.startsWith(name + '{') && label.test(line))
  const value = lines.reduce((sum, line) => sum + Number(line.split('} ')[1]?.split(' ')[0]), 0)
  if (!lines.length || !Number.isFinite(value)) throw Error('Missing metric ' + name)
  return value
}
const path = `.roster-${project}.jsonl.local`
const samples = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
const previous = samples.at(-1)
const at = new Date().toISOString()
const since = previous?.at ?? at
const db = createClient(url, key, {auth: {persistSession: false}})
const {data, error, count} = await db.from('api_call_logs').select('status,duration_ms,metadata', {count:'exact'})
  .eq('endpoint','/functions/v1/sync-roster').gte('created_at', since).lt('created_at', at)
if (error) throw Error(error.message)
if (count !== data.length) throw Error('Log interval too large for one page')
const sample = {
  at, since, databaseBytes: metric('pg_database_size_bytes', /datname="postgres"/),
  dbNetworkTxBytes: metric('node_network_transmit_bytes_total', /device="(?!lo")/),
  logEntries: count, partial: data.filter(r => r.status === 'partial').length,
  errors: data.filter(r => r.status === 'error').length,
  slowestMs: Math.max(0,...data.map(r => r.duration_ms)),
  processed: data.reduce((sum,r) => sum + (r.metadata?.totalRows ?? 0), 0),
  written: data.reduce((sum,r) => sum + (r.metadata?.written ?? 0), 0)
}
if (previous) {
  sample.growthBytes = sample.databaseBytes - previous.databaseBytes
  sample.networkDeltaBytes = sample.dbNetworkTxBytes >= previous.dbNetworkTxBytes
    ? sample.dbNetworkTxBytes - previous.dbNetworkTxBytes : null
}
appendFileSync(path, JSON.stringify(sample) + '\n', {mode:0o600})
console.log(JSON.stringify([...samples, sample].slice(-10), null, 2))
