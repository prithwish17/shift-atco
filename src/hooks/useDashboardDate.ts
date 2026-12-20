import { useState, useEffect } from "react";

function getISTDateKey(now = new Date()): string {
  const istDate = new Date(now.getTime() + 330 * 60 * 1000);
  const y = istDate.getUTCFullYear();
  const m = String(istDate.getUTCMonth() + 1).padStart(2, "0");
  const d = String(istDate.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function msUntilNextISTMidnight(now = new Date()): number {
  const istNow = new Date(now.getTime() + 330 * 60 * 1000);
  const nextIstMidnightUtcMs =
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate() + 1, 0, 0, 0) -
    330 * 60 * 1000;
  return Math.max(1000, nextIstMidnightUtcMs - now.getTime());
}

export function useDashboardDate() {
  const [istToday, setIstToday] = useState(() => getISTDateKey());
  useEffect(() => {
    const timer = setTimeout(() => setIstToday(getISTDateKey()), msUntilNextISTMidnight());
    return () => clearTimeout(timer);
  }, [istToday]);

  return istToday;
}
