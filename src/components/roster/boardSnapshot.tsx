import { format } from "date-fns";
import html2canvas from "html2canvas";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { GridSection, RosterGridModel } from "@/lib/rosterGrid";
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

// Stack wide night units. Never split a merged assignment across tables.
export function portraitSections(section: GridSection): GridSection[] {
  const split = section.columns.findIndex(column => column.half === "2nd");
  if (section.key !== "units" || split <= 0 ||
      section.rows.some(row => row.cells.some((cell, i) => i < split && i + (cell.colSpan ?? 1) > split))) {
    return [section];
  }
  return [[0, split], [split, section.columns.length]].map(([from, to]) => ({
    ...section,
    columns: section.columns.slice(from, to),
    rows: section.rows.map(row => ({ ...row, cells: row.cells.slice(from, to) })),
  }));
}

function snapshotMarkup({ date, group, teams, model, derived }: BoardSnapshot) {
  const portrait = model && { ...model, sections: model.sections.flatMap(portraitSections) };
  return (
    <div className="roster-display rd-light rd-snapshot">
      <header>
        <div className="flex justify-between font-bold">
          <span>{group.name} shift</span>
          <span>{format(date, "EEE, d MMM yyyy")}</span>
        </div>
        <div className="flex justify-between">
          <span>Team {teams.join(" / ") || "—"} · {group.window.replace(/(\d\d)(\d\d)/g, "$1:$2")}</span>
          <span>NSCBIA Kolkata</span>
        </div>
        {derived && <div>Derived from duty schedules</div>}
      </header>
      {portrait && <Command model={portrait} />}
      <div className="rd-stage"><BoardRoster model={portrait} group={group} /></div>
      <footer className="flex items-center justify-between">
        <b>atcora.in</b>
        <span>Your next shift, on your radar.</span>
      </footer>
    </div>
  );
}

// Twice the pixel width of a 1080 × 2340 phone. Reflow only taller boards
// so a fit-to-screen preview doesn't leave unused space on either side.
const IMAGE_WIDTH = 2160;
const PHONE_RATIO = 2340 / 1080;

export function fitBoardToPhone(board: HTMLElement) {
  let width = board.offsetWidth;
  if (board.offsetHeight > width * PHONE_RATIO) {
    board.classList.add("rd-compact");
    // Leave as much room for text as possible. Widening the tables can
    // remove line wraps, so measure again at each candidate width.
    let max = Math.max(width, Math.ceil(board.offsetHeight / PHONE_RATIO));
    while (width < max) {
      const mid = Math.floor((width + max) / 2);
      board.style.width = mid + "px";
      if (board.offsetHeight <= mid * PHONE_RATIO) max = mid;
      else width = mid + 1;
    }
    board.style.width = width + "px";
  }
  return IMAGE_WIDTH / width;
}

function landscapeMarkup({ date, group, teams, model, derived }: BoardSnapshot) {
  return (
    <div className="roster-display rd-light rd-landscape rd-pdf">
      <BoardHeader date={date} shift={group} teams={teams} derived={derived} />
      {model && <Command model={model} />}
      <div className="rd-stage"><BoardRoster landscape model={model} group={group} /></div>
      <footer><b>atcora.in</b><span>Your next shift, on your radar.</span></footer>
    </div>
  );
}

async function renderBoard(props: BoardSnapshot, landscape: boolean) {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-10000px;top:0;pointer-events:none";
  host.setAttribute("aria-hidden", "true");
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(landscape ? landscapeMarkup(props) : snapshotMarkup(props)));
    const board = host.firstElementChild as HTMLElement;
    // Trigger layout before waiting for the board font to finish loading.
    board.getBoundingClientRect();
    await document.fonts.ready;
    const stage = board.querySelector<HTMLElement>(".rd-stage")!;
    if (landscape) fitBoard(stage);
    const scale = landscape ? 3840 / board.offsetWidth : fitBoardToPhone(board);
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
    return canvas;
  } finally {
    root.unmount();
    host.remove();
  }
}

export async function createBoardImage(props: BoardSnapshot) {
  const canvas = await renderBoard(props, false);
  try {
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(value => value ? resolve(value) : reject(new Error("PNG encoding failed")), "image/png"));
    return new File([blob], `atcora.in-${format(props.date, "yyyy-MM-dd")}-${props.group.name}.png`, { type: blob.type });
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function rosterPdfName(teams: string[], shift: string, date: Date) {
  const team = teams.join("-") || "Unassigned";
  return `Team ${team} - ${shift} Shift - ${format(date, "yyyy-MM-dd")}.pdf`;
}

export async function createBoardPdf(props: BoardSnapshot) {
  const { jsPDF } = await import("jspdf");
  const canvas = await renderBoard(props, true);
  try {
    const pdf = new jsPDF({ orientation: "landscape", unit: "pt", format: [960, 540] });
    pdf.addImage(canvas, "PNG", 0, 0, 960, 540, undefined, "FAST");
    const name = rosterPdfName(props.teams, props.group.name, props.date);
    return new File([pdf.output("blob")], name, { type: "application/pdf" });
  } finally {
    canvas.width = canvas.height = 0;
  }
}
