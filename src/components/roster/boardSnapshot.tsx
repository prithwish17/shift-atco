import { format } from "date-fns";
import html2canvas from "html2canvas";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { RosterGridModel } from "@/lib/rosterGrid";
import type { ShiftRosterGroup } from "@/lib/shiftRoster";
import BoardRoster, { BoardHeader, Command } from "./BoardRoster";
import { fitBoard } from "./useBoardFit";
import "@fontsource-variable/roboto-condensed";
import "./rosterDisplay.css";
import "./boardSnapshot.css";

export interface BoardSnapshot {
  date: Date;
  teams: string[];
  group: ShiftRosterGroup;
  model: RosterGridModel | null;
  derived: boolean;
}

const ATCORA_URL = "https://atcora.in/";

function landscapeMarkup({ date, group, teams, model, derived }: BoardSnapshot) {
  return (
    <div className="roster-display rd-light rd-landscape rd-pdf">
      <BoardHeader date={date} shift={group} teams={teams} derived={derived} />
      {model && <Command model={model} group={group} />}
      <div className="rd-stage"><BoardRoster landscape model={model} group={group} /></div>
      <footer>
        <a href={ATCORA_URL}>Your roster, leave and more in one tap <b>Open atcora.in</b></a>
      </footer>
    </div>
  );
}

async function renderBoard(props: BoardSnapshot) {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-10000px;top:0;pointer-events:none";
  host.setAttribute("aria-hidden", "true");
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(landscapeMarkup(props)));
    const board = host.firstElementChild as HTMLElement;
    // Trigger layout before waiting for the board font to finish loading.
    board.getBoundingClientRect();
    await document.fonts.ready;
    const stage = board.querySelector<HTMLElement>(".rd-stage")!;
    fitBoard(stage);
    const scale = 3840 / board.offsetWidth;
    // html2canvas measures baselines with a hidden 1px image in the
    // original body. Undo Tailwind's block reset only for that probe.
    const metrics = document.createElement("style");
    metrics.textContent = 'body > div[style*="visibility: hidden"] > img[width="1"][height="1"] { display: inline; }';
    host.append(metrics);
    const canvas = await html2canvas(board, {
      scale,
      logging: false,
      backgroundColor: "#e8eef4",
    });
    // Canvas capture flattens the anchor. Keep its bounds for the PDF link.
    const link = board.querySelector("footer a")!.getBoundingClientRect();
    const page = board.getBoundingClientRect();
    return {
      canvas,
      link: {
        x: (link.left - page.left) / page.width,
        y: (link.top - page.top) / page.height,
        width: link.width / page.width,
        height: link.height / page.height,
      },
    };
  } finally {
    root.unmount();
    host.remove();
  }
}

export function rosterPdfName(teams: string[], shift: string, date: Date) {
  const team = teams.join("-") || "Unassigned";
  return `Team ${team} - ${shift} Shift - ${format(date, "yyyy-MM-dd")}.pdf`;
}

export async function createBoardPdf(props: BoardSnapshot) {
  const { jsPDF } = await import("jspdf");
  const { canvas, link } = await renderBoard(props);
  try {
    const pdf = new jsPDF({ orientation: "landscape", unit: "pt", format: [960, 540] });
    const width = pdf.internal.pageSize.getWidth();
    const height = pdf.internal.pageSize.getHeight();
    pdf.addImage(canvas, "PNG", 0, 0, width, height, undefined, "FAST");
    pdf.link(link.x * width, link.y * height, link.width * width, link.height * height, { url: ATCORA_URL });
    const name = rosterPdfName(props.teams, props.group.name, props.date);
    return new File([pdf.output("blob")], name, { type: "application/pdf" });
  } finally {
    canvas.width = canvas.height = 0;
  }
}
