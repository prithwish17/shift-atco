import { useLayoutEffect, type RefObject } from "react";

// Compare the wrapped text at the same font size. A short status list can
// share one column, leaving the rest of the row for remarks and training.
function fitDetails(strip: HTMLElement) {
  strip.dataset.layout = "row";
  if (!strip.querySelector(".rd-note") || !strip.querySelector(".rd-status section + section")) return;
  let shortest = strip.offsetHeight;
  let width = "";
  strip.dataset.layout = "stack";
  for (const candidate of ["32%", "38%", "26%", "44%", "50%"]) {
    strip.style.setProperty("--status-width", candidate);
    const height = strip.offsetHeight;
    if (height < shortest && strip.scrollWidth <= strip.clientWidth) {
      shortest = height;
      width = candidate;
    }
  }
  if (width) strip.style.setProperty("--status-width", width);
  else strip.dataset.layout = "row";
}

export function fitBoard(stage: HTMLElement) {
  if (!stage.clientWidth || !stage.clientHeight) return;
  const tables = stage.querySelector<HTMLElement>(".rd-tables");
  const paired = tables?.querySelectorAll(".rd-positions").length === 2;
  if (tables) tables.style.gridTemplateColumns = paired && stage.clientWidth > stage.clientHeight
    ? "repeat(2, minmax(0, 1fr))" : "1fr";
  const limit = Math.min(stage.clientWidth, stage.clientHeight);
  function fits() {
    return stage.scrollHeight <= stage.clientHeight && stage.scrollWidth <= stage.clientWidth;
  }
  function maximize(low: number, high: number) {
    while (high - low > 0.25) {
      const size = (low + high) / 2;
      stage.style.fontSize = size + "px";
      if (fits()) low = size;
      else high = size;
    }
    stage.style.fontSize = low + "px";
    return low;
  }

  // Fit the board as a unit so spare width never enlarges just one table.
  const strip = stage.querySelector<HTMLElement>(".rd-other");
  if (strip) strip.dataset.layout = "row";
  const best = maximize(0, limit);
  if (strip) {
    fitDetails(strip);
    // Reinvest any height saved by stacking in the main roster.
    if (strip.dataset.layout === "stack") {
      maximize(best, limit);
      fitDetails(strip);
    }
  }
}

// Measure the actual tables, including merged cells and wrapped names. The
// stage's flex children keep their intrinsic minimum height even under pressure.
export function useBoardFit(ref: RefObject<HTMLDivElement>, content: unknown) {
  useLayoutEffect(() => {
    const stage = ref.current;
    if (!stage) return;

    const fit = () => fitBoard(stage);
    fit();
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(stage);
    document.fonts.addEventListener("loadingdone", schedule);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      document.fonts.removeEventListener("loadingdone", schedule);
    };
  }, [ref, content]);
}
