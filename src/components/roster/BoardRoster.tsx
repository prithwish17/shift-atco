import { format } from "date-fns";
import type { ReactNode } from "react";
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

function Assignment({ person }: { person: RosterPerson }) {
  const detail = [person.timeWindow, ...person.flags, person.isOffTeam && person.team].filter(Boolean);
  return (
    <span className="rd-person">
      {person.name || person.raw}
      {detail.length > 0 && <small> {detail.join(" · ")}</small>}
    </span>
  );
}

export function Command({ model }: { model: RosterGridModel }) {
  if (!model.supervision.length) return null;
  return (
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

function Matrix({ section: source, sideBySide }: { section: GridSection; sideBySide: boolean }) {
  const section = compactUnits(source);
  const second = section.columns.findIndex(column => column.half === "2nd");
  const headings: { label: string; group: string; span: number; start: number }[] = [];
  for (const [start, column] of section.columns.entries()) {
    const last = headings[headings.length - 1];
    if (last?.label === column.label) last.span++;
    else headings.push({ label: column.label, group: column.group, span: 1, start });
  }
  return (
    <table data-single-alpha={section.columns.filter(column => column.group === "acc-alpha").length === 1} className={`rd-matrix rd-${section.key}`} aria-label={section.title}>
      <thead>
        <tr>
          <th scope="col">{section.key === "units" ? "Sector" : "Position"}</th>
          {headings.map(({ label, group, span, start }) => (
            <th data-divider={second > 0 && start === second} key={label} data-group={group} scope="col" colSpan={span}>{label.replace(" · ", " ")}</th>
          ))}
        </tr>
      </thead>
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
  const status = buildStatusBoxes(model, group).filter(box => box.entries.length);
  const other = model?.unplaced ?? [];
  const notes = model?.notes ?? [];
  return (
    <>
      {!!model?.sections.length && (
        <div className="rd-tables">
          {model.sections.flatMap(section => landscape ? splitPositions(section) : [section]).map((section, index) => (
            <Matrix key={`${section.key}-${index}`} section={section} sideBySide={sideBySide} />
          ))}
        </div>
      )}
      {!model && group.members.length > 0 && (
        <div className="rd-list">
          {group.members.map(member => (
            <div key={member.key}>
              {member.name} <small>{[member.position, member.duty].filter(Boolean).join(" · ")}</small>
            </div>
          ))}
        </div>
      )}
      {!model && !group.members.length && !status.length && <p className="rd-empty">No assignments published</p>}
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
                        {entry.name.replace(/-(JGM|DGM|AGM|MGR|SM|AM|JE)$/i, "")}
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
    </>
  );
}
