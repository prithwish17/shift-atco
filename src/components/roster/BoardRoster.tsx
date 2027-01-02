import { format } from "date-fns";
import { createContext, Fragment, useContext, type ReactNode } from "react";
import type { GridCell, GridRow, GridSection, RosterGridModel, RosterPerson } from "@/lib/rosterGrid";
import type { ShiftRosterGroup } from "@/lib/shiftRoster";
import { isUnitName } from "@/lib/rosterGrid";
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

/** True when a merged cell joins this row to another one. */
const isMerged = (rows: GridRow[], index: number) => rows.some((row, i) =>
  i <= index && row.cells.some(cell => cell.rowSpan > 1 && i + cell.rowSpan > index));

// Keep merged assignments intact when balancing the two position tables.
function splitPositions(section: GridSection): GridSection[] {
  if (section.key !== "positions" || section.rows.length < 2) return [section];
  // IATS goes in the right-hand table, wherever the sheet lists it.
  const iats = section.rows.filter((row, i) => /^IATS\b/i.test(row.label.trim()) && !isMerged(section.rows, i));
  const rows = [...section.rows.filter(row => !iats.includes(row)), ...iats];
  // The most even split that cuts through no merged cell.
  const middle = Math.ceil(rows.length / 2);
  const split = rows.map((_, i) => i).slice(1)
    .filter(at => !rows.slice(0, at).some((row, i) => row.cells.some(cell => i + cell.rowSpan > at)))
    .sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))[0];
  if (!split) return [section];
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
  const before = person.flags.join(" · ");
  const after = person.isOffTeam ? person.team : "";
  const turns = [person.timeWindow, person.dutyNote].filter(Boolean).join(" ").replace(/\d{3,4}\s*[-–]\s*\d{3,4}/g, "($&)");
  return (
    <span className="rd-person">
      {person.name || person.raw}
      {(before || ope || after) && (
        <small> {before}{before && ope && " · "}{ope && <Ope />}{(before || ope) && after && " · "}{after}</small>
      )}
      {turns && (
        // Moves below the name as a whole when it does not fit beside it, and
        // then wraps between turns, never inside a time.
        <> <small className="rd-turns">{turns.split(" ").map((word, i) => <Fragment key={i}>{i > 0 && " "}<span>{word}</span></Fragment>)}</small></>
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

const isNote = (person: RosterPerson) => isUnitName(person.name || person.raw);

/**
 * "OCC (0830-0930)" in a cell is not a person: it is another turn of whoever is
 * named before it, in the same cell or the one to its left. Write it beside
 * that name, and let the name's box take over a cell that held nothing else.
 * A position with nobody named in its 2nd half is worked by the 1st-half name,
 * so there the turn goes across; a sector's remark is not a turn and stays put.
 */
function attachNotes(section: GridSection): GridSection {
  const rows = section.rows.map(row => {
    // "ADDNL. REMARKS" is free text: reading it as a name drops what follows a slash.
    if (/REMARK/i.test(row.label)) return { ...row, cells: row.cells.map(cell => ({
      ...cell, people: cell.people.map(person => ({ ...person, name: person.raw, timeWindow: undefined })),
    })) };
    // Reliever rows list posts and times of their own.
    if (isReliever(row) || !row.cells.some(cell => cell.people.some(isNote))) return row;
    const cells = row.cells.map(cell => ({ ...cell, people: cell.people.map(person => ({ ...person })) }));
    cells.forEach((cell, c) => {
      const remark = section.columns[c].group === "remark";
      if (remark && section.key === "units") return;
      for (const note of cell.people.filter(isNote)) {
        let owner: RosterPerson | undefined;
        let from = c;
        const at = note.cellRange;
        for (; from >= 0 && (section.key === "positions" || section.columns[from].half === section.columns[c].half); from--) {
          const named = cells[from].people.filter(person => !isNote(person));
          const before = from === c && !at ? named.filter(person => cell.people.indexOf(person) < cell.people.indexOf(note)) : named;
          owner = at && named.every(person => person.cellRange)
            ? named.filter(({ cellRange }) => cellRange!.c0 < at.c0 && cellRange!.r0 <= at.r0 && cellRange!.r1 >= at.r0)
              .sort((a, b) => b.cellRange!.c0 - a.cellRange!.c0)[0]
            : before[before.length - 1];
          // Only the nearest box holding a name can own it.
          if (owner || named.length) break;
        }
        if (!owner) continue;
        const left = cells[from];
        if (from !== c && !remark) {
          const alone = cell.people.every(isNote);
          const between = cells.slice(from + (left.colSpan ?? 1), c);
          const joins = left.rowSpan === 1 && cell.rowSpan === 1 &&
            between.every(gap => !gap.covered && gap.rowSpan === 1 && !gap.people.length);
          if (!alone || !joins) {
            // Already taken over by an earlier note from the same cell.
            if (!cell.covered) continue;
          } else {
            left.colSpan = c - from + (cell.colSpan ?? 1);
            for (const gap of [...between, cell]) gap.covered = true;
          }
        }
        const text = [note.name || note.raw, note.timeWindow].filter(Boolean).join(" ").replace(/[()]/g, " ").replace(/\s+/g, " ").trim();
        owner.dutyNote = [owner.dutyNote, text].filter(Boolean).join(", ");
        cell.people = cell.people.filter(person => person !== note);
      }
    });
    return { ...row, cells };
  });
  // A remark column left with nothing in it is only noise.
  const keep = section.columns.map((column, c) => section.key === "units" || column.group !== "remark" ||
    rows.some(row => row.cells[c].people.length || row.cells[c].covered));
  return {
    ...section,
    columns: section.columns.filter((_, c) => keep[c]),
    rows: rows.map(row => ({ ...row, cells: row.cells.filter((_, c) => keep[c]) })),
  };
}

const isReliever = (row: GridRow) => /RELIEVER/i.test(row.label);

const isTime = (person: RosterPerson) => /^\d{3,4}\s*[-–]\s*\d{3,4}$/.test(person.raw.trim());

// "NAME : UBN/URP-RSR REL(1810-2130)" is a list of turns, not a name and grade;
// reading it as one drops everything after the slash.
const relieverText = (person: RosterPerson): RosterPerson =>
  person.raw.includes(":") ? { ...person, name: person.raw, timeWindow: undefined } : person;

function relieverRow(
  row: GridRow, width: number, second: number,
  placed: { person: RosterPerson; half?: string }[], bothHalves: boolean,
): GridRow {
  const cells = Array.from({ length: width }, (): GridCell => ({ people: [], rowSpan: 1, covered: true }));
  const place = (start: number, colSpan: number, half?: string) => {
    const people = placed.filter(entry => !half || entry.half === half).map(entry => entry.person);
    cells[start] = { people, rowSpan: 1, colSpan, covered: false };
  };
  if (bothHalves) place(0, width);
  else {
    place(0, second, "1st");
    place(second, width - second, "2nd");
  }
  return { ...row, cells };
}

/**
 * Night relievers relieve the sectors, but the sheet lists them by half rather
 * than by rating, which files them under positions. Move them to the foot of
 * the sector table, one box per half with its people listed down it.
 */
function mergeRelievers(sections: GridSection[]): GridSection[] {
  const source = sections.find(section => section.key === "units");
  const positions = sections.find(section => section.key === "positions");
  if (!source || !positions?.rows.some(isReliever)) return sections;
  const units = compactUnits(source);
  const second = units.columns.findIndex(column => column.half === "2nd");
  // Only a table read strictly as 1st half then 2nd half can take them.
  if (second < 1 || units.columns.some((column, i) => column.half !== (i < second ? "1st" : "2nd"))) return sections;
  if (positions.columns.some(column => !column.half)) return sections;
  // Leave the tables alone if a merged cell joins a reliever to another position.
  if (positions.rows.some((row, i) => row.cells.some(cell =>
    positions.rows.slice(i, i + cell.rowSpan).some(other => isReliever(other) !== isReliever(row))))) return sections;

  const halfOf = (c: number) => positions.columns[c].half;
  // First sheet column of the 2nd half; a 1st-half cell reaching it spans both.
  const divider = Math.min(...positions.rows.flatMap(row => row.cells.flatMap((cell, c) =>
    halfOf(c) === "2nd" ? cell.people.map(person => person.cellRange?.c0 ?? Infinity) : [])));

  const relievers = positions.rows.flatMap((row, index) => {
    if (!isReliever(row)) return [];
    // Someone merged down several reliever rows is named on each of them.
    const placed = positions.columns.flatMap((column, c) =>
      positions.rows.slice(0, index + 1).flatMap((above, r) =>
        r + above.cells[c].rowSpan > index
          ? above.cells[c].people.map(person => ({ person: relieverText(person), half: column.half }))
          : []));
    const located = placed.length > 0 && placed.every(({ person }) => person.cellRange);
    if (!located) {
      const bothHalves = row.cells.some((cell, c) =>
        halfOf(c) === "1st" && positions.columns[c + (cell.colSpan ?? 1) - 1]?.half === "2nd");
      return [relieverRow(row, units.columns.length, second, placed, bothHalves)];
    }

    // Some teams write a small table here: times, with the names underneath.
    const under = (time: RosterPerson) => placed.find(({ person }) =>
      person.cellRange!.c0 === time.cellRange!.c0 && person.cellRange!.r0 === time.cellRange!.r1 + 1 && !isTime(person));
    const entries = placed.filter(({ person }) => {
      const match = isTime(person) && under(person);
      if (match) match.person = { ...match.person, timeWindow: person.raw };
      return !match;
    });
    const lines = [...new Set(entries.map(({ person }) => person.cellRange!.r0))].sort((a, b) => a - b);
    return lines.map((line, i) => {
      const people = entries.filter(({ person }) => person.cellRange!.r0 === line)
        .sort((a, b) => a.person.cellRange!.c0 - b.person.cellRange!.c0);
      const bothHalves = people.some(({ person, half }) => half === "1st" && person.cellRange!.c1 >= divider);
      return relieverRow({ ...row, key: `${row.key}#${line}`, label: i ? "" : row.label },
        units.columns.length, second, people, bothHalves);
    });
  });
  const rest = positions.rows.filter(row => !isReliever(row));
  return sections.flatMap(section => {
    if (section === source) return [{ ...units, rows: [...units.rows, ...relievers] }];
    if (section === positions) return rest.length ? [{ ...positions, rows: rest }] : [];
    return [section];
  });
}

// ARR+DEP & SEQ is not worked in halves, though the night sheet's columns
// split its names that way: show everyone together in one box.
function withoutHalves(section: GridSection): GridSection {
  if (!section.columns.some(column => column.half)) return section;
  const [{ group }] = section.columns;
  return {
    ...section,
    columns: [{ key: group, group, label: section.title }],
    rows: section.rows.map(row => {
      const people = row.cells.flatMap(cell => cell.people);
      return { ...row, cells: [{
        people: people.filter((person, i) => people.findIndex(other => other.raw === person.raw) === i),
        rowSpan: 1, covered: false,
      }] };
    }),
  };
}

function PositionTables({ section, sideBySide }: { section: GridSection; sideBySide: boolean }) {
  const index = section.rows.findIndex(row => row.label.replace(/\s/g, "").toUpperCase() === "ARR+DEP&SEQ");
  const arrival = section.rows[index];
  // Keep any assignment spanning this row together with its other positions.
  const separate = arrival && !isMerged(section.rows, index);
  const remaining = separate ? section.rows.filter(row => row !== arrival) : section.rows;
  return (
    <>
      {separate && (
        <Matrix section={withoutHalves({ ...section, rows: [arrival], title: arrival.label })} sideBySide standalone />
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
  // Both halves of a position table get the same width, however many columns
  // each has, so the line between them sits in the middle.
  const halves = section.key === "positions" && !standalone && second > 0 && section.columns.every(column => column.half);
  const headings: { label: string; group: string; span: number; start: number }[] = [];
  for (const [start, column] of section.columns.entries()) {
    const last = headings[headings.length - 1];
    if (last?.label === column.label) last.span++;
    else headings.push({ label: column.label, group: column.group, span: 1, start });
  }
  return (
    <table data-halves={halves || undefined} data-single-alpha={section.columns.filter(column => column.group === "acc-alpha").length === 1} className={`rd-matrix rd-${standalone ? "arrival" : section.key}`} aria-label={section.title}>
      {halves && <colgroup>
        <col style={{ width: "23%" }} />
        {section.columns.map(column => (
          <col key={column.key} style={{ width: `${38.5 / section.columns.filter(other => other.half === column.half).length}%` }} />
        ))}
      </colgroup>}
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
            {row.cells.map((cell, index) => {
              if (cell.covered) return null;
              const { group } = section.columns[index];
              // A box across several ratings belongs to none of their colours.
              const wide = section.columns.slice(index, index + (cell.colSpan ?? 1)).some(column => column.group !== group);
              return <td
                key={section.columns[index].key}
                data-group={wide ? undefined : group}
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
              </td>;
            })}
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
  const sections = mergeRelievers((model?.sections ?? []).flatMap(section => {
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
  }).map(attachNotes));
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
