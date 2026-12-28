// Office TVs often run with a wrong clock. Every reply from our own server
// carries the real time, so measure how far this device is out. No extra
// requests are made: it uses the replies the app already receives.
let offset = 0;
const listeners = new Set<() => void>();

// The header has whole seconds, so ignore differences of that size.
const JITTER_MS = 2000;

export function noteServerTime(response: Pick<Response, "headers">, receivedAt = Date.now()) {
  // A cached reply can carry the time it was stored.
  if (Number(response.headers.get("age")) > 0) return;
  const sent = Date.parse(response.headers.get("date") ?? "");
  if (Number.isNaN(sent)) return;
  const next = sent + 500 - receivedAt;
  if (Math.abs(next - offset) < JITTER_MS) return;
  offset = Math.abs(next) < JITTER_MS ? 0 : next;
  listeners.forEach(listener => listener());
}

/** The current time, corrected for this device's clock error. */
export const serverNow = () => new Date(Date.now() + offset);

export function onClockCorrection(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const clockFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  noteServerTime(response);
  return response;
};
