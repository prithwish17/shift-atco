import { features, type Feature } from "./monitoring";

export const reportQuery = `SELECT distinct_id AS account_key, properties.kind AS signal,
 properties.platform AS device, toUnixTimestamp(timestamp) AS recorded,
 toString(properties.LCP) AS lcp_ms, toString(properties.INP) AS inp_ms,
 toString(properties.CLS) AS cls_score, toString(properties.TTFB) AS ttfb_ms
FROM events
WHERE event = 'atcora_monitor' AND timestamp >= now() - INTERVAL 7 DAY
ORDER BY timestamp DESC LIMIT 50000`;

export const metrics = ["LCP", "INP", "CLS", "TTFB"] as const;
type Metric = typeof metrics[number];
type Signal = Feature | "error" | "installed" | "standalone" | "vitals";
export interface Observation {
  key: string;
  signal: Signal;
  device: string;
  time: number;
  vitals: Partial<Record<Metric, number>>;
}

// Only the fixed, comma-free projection above is accepted. Never render CSV
// values as HTML or persist an imported report to a shared device.
export function parseReport(raw: string): Observation[] {
  const lines = raw.trim().split(/\r?\n/);
  const fields = (line: string) => line.split(",").map(v => v.trim().replace(/^"(.*)"$/, "$1"));
  if (fields(lines.shift() || "").join() !== "account_key,signal,device,recorded,lcp_ms,inp_ms,cls_score,ttfb_ms" ||
      !lines.length || lines.length > 50000) throw new Error("Use the supplied PostHog query and export its results as CSV with headers.");
  const signals = [...Object.keys(features), "error", "installed", "standalone", "vitals"];
  return lines.map((line, i) => {
    const [key, signal, device, seconds, ...values] = fields(line);
    const time = Number(seconds) * 1000;
    if (!/^[a-f0-9]{32}$/.test(key) || !signals.includes(signal) ||
        !["Android", "iOS", "Windows", "Mac", "Other"].includes(device) ||
        !/^\d{10}$/.test(seconds) || values.length !== 4) throw new Error(`Invalid monitoring row ${i + 2}.`);
    const vitals: Observation["vitals"] = {};
    values.forEach((value, index) => {
      if (signal !== "vitals" || ["", "null", "NULL", "\\N"].includes(value)) return;
      if (!Number.isFinite(Number(value)) || Number(value) < 0) throw new Error(`Invalid timing on row ${i + 2}.`);
      vitals[metrics[index]] = Number(value);
    });
    return { key, signal: signal as Signal, device, time, vitals };
  });
}

export function summarize(rows: Observation[]) {
  const people = new Map<string, { last: number; signals: Set<Signal>; devices: Set<string> }>();
  const devices = new Map<string, Set<string>>();
  const samples: Record<Metric, number[]> = { LCP: [], INP: [], CLS: [], TTFB: [] };
  for (const row of rows) {
    const person = people.get(row.key) ?? { last: 0, signals: new Set<Signal>(), devices: new Set<string>() };
    person.last = Math.max(person.last, row.time);
    person.signals.add(row.signal);
    person.devices.add(row.device);
    people.set(row.key, person);
    if (!devices.has(row.device)) devices.set(row.device, new Set());
    devices.get(row.device)!.add(row.key);
    for (const metric of metrics) {
      const value = row.vitals[metric];
      if (value !== undefined) samples[metric].push(value);
    }
  }
  const accounts = Array.from(people, ([key, value]) => ({ key, ...value })).sort((a, b) => b.last - a.last);
  const count = (signal: Signal) => accounts.filter(p => p.signals.has(signal)).length;
  const usage = (Object.keys(features) as Feature[]).map(key => ({ name: features[key], count: count(key) }))
    .sort((a, b) => b.count - a.count);
  const vitals = metrics.map(metric => {
    const values = samples[metric].sort((a, b) => a - b);
    return { metric, n: values.length, p75: values[Math.ceil(values.length * .75) - 1] };
  });
  return { accounts, devices, usage, vitals, installed: count("installed"), standalone: count("standalone"), errors: count("error") };
}

// A background error or a performance sample alone doesn't establish app usage.
export function usageGroups(rows: Observation[]) {
  const events = rows.filter(r => r.signal !== "error" && r.signal !== "vitals");
  const people = (subset: Observation[]) => summarize(subset).accounts;
  return {
    active: people(events),
    installed: people(events.filter(r => r.signal === "installed" || r.signal === "standalone")),
    standalone: people(events.filter(r => r.signal === "standalone")),
    newInstalls: people(events.filter(r => r.signal === "installed")),
  };
}

const thresholds = { LCP: [2500, 4000], INP: [200, 500], CLS: [0.1, 0.25], TTFB: [800, 1800] };
export function rating(metric: Metric, value?: number) {
  const [good, fair] = thresholds[metric];
  if (value === undefined) return "Waiting";
  return value <= good ? "Good" : value <= fair ? "Needs improvement" : "Poor";
}
