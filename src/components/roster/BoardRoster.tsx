import { format } from "date-fns";
import { createContext, useContext, type ReactNode } from "react";
import type { GridSection, RosterGridModel, RosterPerson } from "@/lib/rosterGrid";
import type { ShiftRosterGroup } from "@/lib/shiftRoster";
import { buildStatusBoxes } from "@/lib/rosterStatus";

export function BoardHeader({ date, shift, teams, derived, children }: {
  date: Date;
  shift: Pick<ShiftRosterGroup, "name" | "window">;
  teams: string[];
  derived: boolean;
  children?: ReactNode;
}) {
  return (
    <header className="rd-header">
      <div className="rd-shift">
        <strong>Team {teams.join(" / ") || "—"}</strong>
        <div>
          <b>{shift.name} shift</b>
          <div className="rd-window">{shift.window.replace(/(\d{2})(\d{2})/g, "$1:$2")}</div>
        </div>
      </div>
      <div className="rd-date">
        <b>{format(date, "EEEE, d MMM yyyy")}</b>
        <div className="rd-location">
          {derived && <span>From schedules</span>}
          <span className="rd-airport">NSCBIA Kolkata</span>
          {children}
        </div>
      </div>
    </header>
  );
}

// Keep merged assignments intact when balancing the two position tables.
function splitPositions(section: GridSection): GridSection[] {
  const { rows } = section;
  if (section.key !== "positions" || rows.length < 2) return [section];
  const split = Math.ceil(rows.length / 2);
  if (rows.slice(0, split).some((row, i) => row.cells.some(cell => i + cell.rowSpan > split))) {
    return [section];
  }
  return [rows.slice(0, split), rows.slice(split)].map(rows => ({ ...section, rows }));
}

const gradeSuffix = /-(JGM|DGM|AGM|MGR|SM|AM|JE)$/i;
// Extra duty rows can spell out the assignment: "NAME: UBN-PLR (1330-1530)".
const dutyKey = (name: string) => name.split(":")[0].trim().replace(gradeSuffix, "").toUpperCase().replace(/\s+/g, " ");
const OpeNames = createContext<ReadonlySet<string>>(new Set());

function opeNames(boxes: ReturnType<typeof buildStatusBoxes>) {
  const entries = boxes.find(box => box.key === "ope")?.entries ?? [];
  return new Set(entries.map(entry => dutyKey(entry.name)).filter(Boolean));
}

const Ope = () => <span className="rd-ope">OPE</span>;

function Assignment({ person }: { person: RosterPerson }) {
  const ope = useContext(OpeNames).has(dutyKey(person.name || person.raw));
  const before = [person.timeWindow, ...person.flags].filter(Boolean).join(" · ");
  const after = person.isOffTeam ? person.team : "";
  return (
    <span className="rd-person">
      {person.name || person.raw}
      {(before || ope || after) && (
        <small> {before}{before && ope && " · "}{ope && <Ope />}{(before || ope) && after && " · "}{after}</small>
      )}
    </span>
  );
}

export function Command({ model, group }: { model: RosterGridModel; group: ShiftRosterGroup }) {
  if (!model.supervision.length) return null;
  return (
    <OpeNames.Provider value={opeNames(buildStatusBoxes(model, group))}>
      <div className="rd-command">
        {model.supervision.map(band => (
          <section key={band.key}>
            <strong>{band.label}</strong>
            <div>
              {band.people.map(person => <Assignment key={person.key} person={person} />)}
              {band.notes.map(note => <small key={note}> {note}</small>)}
            </div>
          </section>
        ))}
      </div>
    </OpeNames.Provider>
  );
}

// A covering column only needs its own track when a controller is also
// assigned in the adjacent column on at least one of the same rows.
function compactUnits(section: GridSection): GridSection {
  if (section.key !== "units") return section;
  const merge = new Set<number>();
  section.columns.forEach((column, index) => {
    if (!column.covering || section.columns[index - 1]?.label !== column.label) return;
    const overlap = section.rows.some(({ cells }) => {
      const single = cells[index - 1];
      const shared = cells[index];
      return (single.covered || single.people.length) && (shared.covered || shared.people.length);
    });
    if (!overlap) merge.add(index);
  });
  if (!merge.size) return section;
  return {
    ...section,
    columns: section.columns.filter((_, index) => !merge.has(index)),
    rows: section.rows.map(row => ({
      ...row,
      cells: row.cells.flatMap((cell, index) => {
        if (merge.has(index)) return [];
        if (merge.has(index + 1) && !cell.people.length && !cell.covered) return [row.cells[index + 1]];
        return [cell];
      }),
    })),
  };
}

function PositionTables({ section, sideBySide }: { section: GridSection; sideBySide: boolean }) {
  const index = section.rows.findIndex(row => row.label.replace(/\s/g, "").toUpperCase() === "ARR+DEP&SEQ");
  const arrival = section.rows[index];
  // Keep any assignment spanning this row together with its other positions.
  const separate = arrival && !section.rows.some((row, i) =>
    i <= index && row.cells.some(cell => cell.rowSpan > 1 && i + cell.rowSpan > index));
  const remaining = separate ? section.rows.filter(row => row !== arrival) : section.rows;
  return (
    <>
      {separate && (
        <Matrix section={{ ...section, rows: [arrival], title: arrival.label }} sideBySide standalone />
      )}
      {remaining.length > 0 && splitPositions({ ...section, rows: remaining }).map((part, i) => (
        <Matrix key={i} section={part} sideBySide={sideBySide} />
      ))}
    </>
  );
}

function Matrix({ section: source, sideBySide, standalone = false }: { section: GridSection; sideBySide: boolean; standalone?: boolean }) {
  const section = compactUnits(source);
  const second = section.columns.findIndex(column => column.half === "2nd");
  const headings: { label: string; group: string; span: number; start: number }[] = [];
  for (const [start, column] of section.columns.entries()) {
    const last = headings[headings.length - 1];
    if (last?.label === column.label) last.span++;
    else headings.push({ label: column.label, group: column.group, span: 1, start });
  }
  return (
    <table data-single-alpha={section.columns.filter(column => column.group === "acc-alpha").length === 1} className={`rd-matrix rd-${standalone ? "arrival" : section.key}`} aria-label={section.title}>
      {!standalone && <thead>
        <tr>
          <th scope="col">{section.key === "units" ? "Sector" : "Position"}</th>
          {headings.map(({ label, group, span, start }) => (
            <th data-divider={second > 0 && start === second} key={label} data-group={group} scope="col" colSpan={span}>{label.replace(" · ", " ")}</th>
          ))}
        </tr>
      </thead>}
      <tbody>
        {section.rows.map(row => (
          <tr key={row.key}>
            <th scope="row">{row.label.replace(/\s*&\s*/g, " & ")}</th>
            {row.cells.map((cell, index) => cell.covered ? null : (
              <td
                key={section.columns[index].key}
                data-group={section.columns[index].group}
                data-divider={second > 0 && index === second}
                rowSpan={cell.rowSpan}
                colSpan={cell.colSpan}
              >
                {standalone && section.columns[index].half && (cell.colSpan ?? 1) === 1 && (
                  <strong className="rd-half">{section.columns[index].half} half</strong>
                )}
                {cell.people.length ? (
                  <div className={sideBySide && cell.people.length > 1 ? "rd-side-by-side" : undefined}>
                    {cell.people.map(person => <Assignment key={person.key} person={person} />)}
                  </div>
                ) : <span className="rd-vacant">—</span>}
                {cell.rowSpan === 1 && cell.covers && cell.covers.length > 1 &&
                  <small>Covers {cell.covers.join(" + ")}</small>}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function BoardRoster({ model, group, landscape = false }: {
  model: RosterGridModel | null;
  group: ShiftRosterGroup;
  landscape?: boolean;
}) {
  const sideBySide = landscape && (group.code === "M" || group.code === "A");
  const boxes = buildStatusBoxes(model, group);
  const ope = opeNames(boxes);
  // SAR and OPE are marked beside each name instead of listed again below.
  const status = boxes.filter(box => box.key === "leave" && box.entries.length);
  // Without a grid, extra duty names appear nowhere else.
  const members = model ? [] : [...group.members, ...group.extraDuty];
  const other = model?.unplaced ?? [];
  const training: RosterGridModel["notes"] = [];
  const notes: RosterGridModel["notes"] = [];
  for (const note of model?.notes ?? []) {
    if (/^TRAINING\b/i.test(note.key)) training.push(note);
    else notes.push(note);
  }
  // Some sheets publish combined training/remarks as a position. Keep its
  // original text, including instructions after a slash and all time windows.
  const sections = (model?.sections ?? []).flatMap(section => {
    if (section.key !== "positions") return [section];
    const rows = section.rows.filter(row => {
      if (!/^TRAINING\s*[/&]\s*REMARKS?$/i.test(row.label) ||
          row.cells.some(cell => cell.rowSpan > 1 || cell.covered)) return true;
      const lines = row.cells.flatMap(cell => cell.people.map(person => person.raw));
      if (!lines.length) return true;
      training.push({ key: row.key, label: "Training & Remarks", lines });
      return false;
    });
    return rows.length ? [{ ...section, rows }] : [];
  });
  return (
    <OpeNames.Provider value={ope}>
      {!!sections.length && (
        <div className="rd-tables">
          {sections.map(section => landscape && section.key === "positions" ? (
            <PositionTables key={section.key} section={section} sideBySide={sideBySide} />
          ) : (
            <Matrix key={section.key} section={section} sideBySide={sideBySide} />
          ))}
        </div>
      )}
      {members.length > 0 && (
        <div className="rd-list">
          {members.map(member => (
            <div key={member.key}>
              {member.name} <small>
                {ope.has(dutyKey(member.name)) && <><Ope />{(member.position || member.duty) && " · "}</>}
                {[member.position, member.duty].filter(Boolean).join(" · ")}
              </small>
            </div>
          ))}
        </div>
      )}
      {!model && !members.length && !status.length && <p className="rd-empty">No assignments published</p>}
      {training.map(bucket => (
        <section className="rd-training" key={bucket.key}>
          <strong>{bucket.label}</strong>
          <ol>
            {bucket.lines.map((line, i) => (
              <li key={i}>
                <span aria-hidden="true">{i + 1}</span>
                <div>{line}</div>
              </li>
            ))}
          </ol>
        </section>
      ))}
      {(status.length > 0 || other.length > 0 || notes.length > 0) && (
        <aside className="rd-other">
          {other.length > 0 && <section><strong>Other assignments</strong>
            {other.map(person => <Assignment key={person.key} person={person} />)}
          </section>}
          {status.length > 0 && (
            <div className="rd-status">
              {status.map(box => (
                <section key={box.key} style={{ flexGrow: Math.sqrt(box.entries.length) }}>
                  <strong>{box.label}</strong>
                  <div>
                    {box.entries.map(entry => (
                      <span key={entry.key}>
                        {entry.name.replace(gradeSuffix, "")}
                        {entry.detail && <small> {entry.detail}</small>}
                      </span>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
          {notes.map(bucket => (
            <section className="rd-note" key={bucket.key}
              style={{ flexGrow: Math.max(1, bucket.lines.join(" ").length / 55) }}>
              <strong>{bucket.label}</strong>
              <div>{bucket.lines.join(" · ")}</div>
            </section>
          ))}
        </aside>
      )}
    </OpeNames.Provider>
  );
}
