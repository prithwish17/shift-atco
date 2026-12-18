import { useLayoutEffect, type RefObject } from "react";

// Measure the actual tables, including merged cells and wrapped names. The
// stage's flex children keep their intrinsic minimum height even under pressure.
export function useBoardFit(ref: RefObject<HTMLDivElement>, content: unknown) {
  useLayoutEffect(() => {
    const stage = ref.current;
    if (!stage) return;

    function fit() {
      if (!stage || !stage.clientWidth || !stage.clientHeight) return;
      const tables = stage.querySelector<HTMLElement>(".rd-tables");
      const layouts = tables?.children.length === 2
        ? ["7fr 3fr", "3fr 2fr", "5fr 4fr", "2fr 1fr", "1fr 1fr", "1fr"]
        : ["1fr"];
      const limit = Math.min(stage.clientWidth, stage.clientHeight);
      function fits() {
        return stage!.scrollHeight <= stage!.clientHeight && stage!.scrollWidth <= stage!.clientWidth;
      }
      function maximize(element: HTMLElement, low: number, high: number) {
        while (high - low > 0.25) {
          const size = (low + high) / 2;
          element.style.fontSize = size + "px";
          if (fits()) low = size;
          else high = size;
        }
        element.style.fontSize = low + "px";
        return low;
      }

      const matrices = Array.from(stage.querySelectorAll<HTMLElement>("table"));
      matrices.forEach(table => table.style.removeProperty("font-size"));
      let best = 0;
      let layout = layouts[0];
      for (const candidate of layouts) {
        if (tables) tables.style.gridTemplateColumns = candidate;
        stage.style.fontSize = best + 0.25 + "px";
        if (!fits()) continue;
        best = maximize(stage, best, limit);
        layout = candidate;
      }
      if (tables) tables.style.gridTemplateColumns = layout;
      stage.style.fontSize = best + "px";
      // Use spare space independently, keeping the two matrices visually related.
      for (const table of matrices) maximize(table, best, best * 1.35);
    }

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
