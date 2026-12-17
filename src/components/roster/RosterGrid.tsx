import { createContext, Fragment, useCallback, useContext, useMemo, useRef, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import {
  personMatchesSearch,
  type GridSection,
  type RosterGridModel,
  type RosterPerson,
} from "@/lib/rosterGrid";
import { STICKY_COLUMN_SHADOW, STICKY_CORNER_SHADOW, STICKY_HEADER_SHADOW } from "@/lib/stickyShadow";
import { ROSTER_TYPE as T } from "@/components/roster/typography";
import { cn } from "@/lib/utils";
import RosterComingSoon from "@/components/roster/RosterComingSoon";

/**
 * RosterGrid — the published roster as the matrix it actually is.
 *
 * Rows are units, columns are rating positions, exactly as the sheet lays them
 * out.  Two things it does that the spreadsheet cannot:
 *
 *   · the unit column and the column headers stay pinned while you scroll,
 *     where the sheet loses both;
 *   · a search highlights matches in place rather than filtering rows away —
 *     filtering a matrix destroys the adjacency that gives it meaning.
 */

interface Props {
  model: RosterGridModel;
  search?: string;
  /**
   * "display" is the wall-monitor layout: a name and its badges share one line,
   * so a cell is one line tall and the screen can be read from across a room.
   */
  variant?: "page" | "display";
  /**
   * Display only: the status boxes, shown in place of the SAR / LEAVE and
   * Extra Duty / Duty Change bands.  Rendered at the foot of both lanes; the
   * display's fit shows it in whichever lane balances the screen.
   */
  aside?: ReactNode;
}

/** Sticky layering: header row over body, unit column over cells, corner over both. */
const STICKY_HEAD = `sticky top-0 z-20 bg-muted ${STICKY_HEADER_SHADOW}`;
const STICKY_UNIT = `sticky left-0 z-10 bg-background ${STICKY_COLUMN_SHADOW}`;
const STICKY_CORNER = `sticky left-0 top-0 z-30 bg-muted ${STICKY_CORNER_SHADOW}`;

/**
 * The Unit column stays as wide as two units written together ("UBN+UKJ").  A
 * longer label wraps onto more lines and makes its row taller instead of
 * widening the column.
 */
const UNIT_WIDTH = "w-[5rem] min-w-[5rem] max-w-[5rem] [overflow-wrap:anywhere]";

/** Lets a label such as "UGT+UKE+UBN+UKJ" wrap after each "+" and "&". */
function UnitLabel({ label }: { label: string }) {
  const parts = label.split(/(?<=[+&])/);
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {part}
          {index < parts.length - 1 ? <wbr /> : null}
        </Fragment>
      ))}
    </>
  );
}

/** Display mode: a name and its badges share one line, so every cell stays one line tall. */
const InlineCells = createContext(false);

function PersonCell({
  person,
  search,
  registerMe,
}: {
  person: RosterPerson;
  search?: string;
  /** Lets the "you" bar scroll this cell into view. */
  registerMe?: (key: string, node: HTMLDivElement | null) => void;
}) {
  const inline = useContext(InlineCells);
  const isMatch = search ? personMatchesSearch(person, search) : false;

  // Grade and rating are deliberately not rendered — the grid reads as names.
  // They stay on the model (they drive the SAR flag, search and the rating
  // checks) and are one hover away, which also explains why a search for a
  // rating highlights a cell showing only a name.
  const detail = [person.grade, person.rating].filter(Boolean).join(" · ");
  const title = [detail, person.alsoAt.length ? `Also on ${person.alsoAt.join(", ")}` : ""]
    .filter(Boolean)
    .join(" — ");

  return (
    <div
      ref={person.isMe && registerMe ? (node) => registerMe(person.key, node) : undefined}
      title={title || undefined}
      className={cn(
        "rounded px-1 py-0.5",
        inline && "flex flex-wrap items-center gap-x-1.5 gap-y-0.5",
        // The search highlight and the "you" highlight have to stay tellable
        // apart, since a search for your own name lights up both.
        isMatch && "bg-amber-200 ring-1 ring-amber-500 dark:bg-amber-500/30 dark:ring-amber-400",
        person.isMe && "bg-primary/10 ring-1 ring-primary",
      )}
    >
      <p className={cn("font-medium", T.body, inline && "rd-name", person.isMe && "text-primary")}>
        {person.name || person.raw}
      </p>
      <div className={cn("flex flex-wrap gap-1", inline && "contents")}>
        {person.timeWindow && (
          <span className={cn("font-mono tabular-nums text-muted-foreground", T.meta)}>{person.timeWindow}</span>
        )}
        {person.flags.map((flag) => (
          <Badge key={flag} variant="outline" className={cn("h-4 px-1", T.tag)}>
            {flag}
          </Badge>
        ))}
        {person.isOffTeam && (
          <Badge variant="secondary" className={cn("h-4 px-1", T.tag)}>
            {person.team}
          </Badge>
        )}
        {/* Just the unit: "NIGHT Reliever-2 · Duty · 1st half" truncates to
            nothing useful in a badge, and the full location is on the title. */}
        {[...new Set(person.alsoAt.map((where) => where.split(" · ")[0]))].map((unit) => (
          <Badge
            key={unit}
            variant="outline"
            className={cn("h-4 max-w-[7rem] truncate border-violet-400 px-1 text-violet-700 dark:border-violet-600 dark:text-violet-300", T.tag)}
          >
            also {unit}
          </Badge>
        ))}
      </div>
    </div>
  );
}

/**
 * Collapses the covering column into the heading of the column it sits beside,
 * so a rating group reads as one heading over two sub-columns — the way the
 * sheet lays it out, and half the header width of labelling both.
 */
function headerGroups(columns: GridSection["columns"]) {
  const groups: { key: string; label: string; span: number }[] = [];

  columns.forEach((column) => {
    const key = `${column.group}:${column.half ?? ""}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.span += 1;
      return;
    }
    groups.push({ key, label: column.label, span: 1 });
  });

  return groups;
}

function SectionTable({
  section,
  search,
  registerMe,
}: {
  section: GridSection;
  search?: string;
  registerMe?: (key: string, node: HTMLDivElement | null) => void;
}) {
  const groups = headerGroups(section.columns);

  return (
    <div>
      <p className={cn("px-1 pb-1 text-muted-foreground", T.section)}>
        {section.title}
      </p>

      {/* Only the table scrolls sideways — the page itself never does. */}
      <div className="isolate overflow-x-auto rounded-lg border border-border/80 shadow-sm bg-card">
        <table className="w-full border-separate border-spacing-0 text-xs">
          <thead>
            <tr>
              <th
                scope="col"
                className={cn(
                  STICKY_CORNER,
                  UNIT_WIDTH,
                  "border-b border-r px-2 py-1.5 text-left font-semibold",
                )}
              >
                Unit
              </th>
              {groups.map((group) => (
                <th
                  key={group.key}
                  scope="col"
                  colSpan={group.span}
                  className={cn(STICKY_HEAD, "min-w-[9rem] border-b border-r px-2 py-1.5 text-left font-semibold last:border-r-0")}
                >
                  {group.label}
                </th>
              ))}
            </tr>
          </thead>

          <tbody className="[&_tr:last-child_th]:border-b-0 [&_tr:last-child_td]:border-b-0">
            {section.rows.map((row) => (
              <tr key={row.key} className="even:bg-muted/30">
                <th
                  scope="row"
                  className={cn(
                    STICKY_UNIT,
                    UNIT_WIDTH,
                    "border-b border-r px-2 py-1.5 text-left align-top font-semibold",
                    // The zebra stripe has to be repeated here: a sticky cell
                    // paints its own background and would otherwise show the
                    // page through it while scrolling.  Opaque, not the row's
                    // `muted/30` — at 30% the names sliding past show through
                    // the frozen column and collide with the unit names.
                    "[tr:nth-child(even)>&]:bg-[hsl(var(--roster-stripe))]",
                  )}
                >
                  <UnitLabel label={row.label} />
                </th>

                {row.cells.map((cell, index) => {
                  // A slot swallowed by a span from the row above emits no
                  // <td> at all — that is what makes rowSpan lay out correctly.
                  if (cell.covered) return null;

                  const spans = cell.rowSpan > 1;
                  // A covering cell whose sectors are not next to each other in
                  // the sheet cannot be drawn as a span, so it says what it
                  // covers instead.
                  const coversLabel =
                    cell.covers && cell.covers.length > 1 ? cell.covers.join(" + ") : null;

                  return (
                    <td
                      key={section.columns[index].key}
                      rowSpan={cell.rowSpan}
                      colSpan={cell.colSpan}
                      title={coversLabel ? `Covers ${coversLabel}` : undefined}
                      className={cn(
                        "border-b border-r px-1.5 py-1 align-top last:border-r-0",
                        // A controller covering two sectors is the sheet's
                        // two-sector/three-controller shape; tint it so the
                        // span reads as deliberate rather than as a gap.
                        spans && "bg-primary/5 align-middle",
                      )}
                    >
                      {cell.people.length === 0 ? (
                        <span className="text-muted-foreground/40">—</span>
                      ) : (
                        <div className="space-y-1">
                          {cell.people.map((person) => (
                            <PersonCell
                              key={person.key}
                              person={person}
                              search={search}
                              registerMe={registerMe}
                            />
                          ))}
                          {!spans && coversLabel ? (
                            <p className={cn("text-muted-foreground", T.meta)}>
                              Covers {coversLabel}
                            </p>
                          ) : null}
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PeopleBand({
  title,
  people,
  search,
  tone,
}: {
  title: string;
  people: RosterPerson[];
  search?: string;
  tone?: string;
}) {
  if (people.length === 0) return null;

  return (
    <div className={cn("rounded-lg border border-border/80 shadow-xs px-2 py-1.5", tone)}>
      <p className={cn("pb-1 text-muted-foreground", T.section)}>
        {title} · {people.length}
      </p>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {people.map((person) => (
          <PersonCell key={person.key} person={person} search={search} />
        ))}
      </div>
    </div>
  );
}

/**
 * The command block, laid out the way the sheet does it: a labelled row per
 * position, the label in its own column beside the name.
 *
 * Rendered as one table rather than a box each, because two similar boxes
 * stacked did not read as two different jobs — which is the whole point of
 * keeping WSO and CMD apart.
 */
function CommandBand({
  bands,
  search,
  registerMe,
}: {
  bands: RosterGridModel["supervision"];
  search?: string;
  registerMe?: (key: string, node: HTMLDivElement | null) => void;
}) {
  if (bands.length === 0) return null;

  return (
    <div className="overflow-hidden rounded-lg border border-border/80 shadow-xs bg-card">
      <table className="w-full border-collapse text-xs">
        <tbody>
          {bands.map((band) => (
            <tr key={band.key} className="border-b last:border-b-0">
              <th
                scope="row"
                // Matches the grid's unit column, so the command block and the
                // matrix below it line up.
                className="w-[6.5rem] border-r bg-muted px-2 py-1.5 text-left align-top font-bold"
              >
                {band.label}
              </th>
              <td className="px-2 py-1.5">
                {band.people.length > 0 && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {band.people.map((person) => (
                      <PersonCell
                        key={person.key}
                        person={person}
                        search={search}
                        registerMe={registerMe}
                      />
                    ))}
                  </div>
                )}
                {band.notes.map((note) => (
                  <p key={note} className={cn("text-muted-foreground", T.meta)}>
                    also {note}
                  </p>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * TRAINING and REMARKS. Rendered verbatim — these lines carry duty timelines,
 * UTC times and emoji separators that must survive exactly as written.
 */
function NoteBand({
  label,
  lines,
  search,
}: {
  label: string;
  lines: string[];
  search?: string;
}) {
  if (lines.length === 0) return null;
  const term = search?.trim().toLowerCase();

  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 dark:border-amber-900 dark:bg-amber-950/30">
      <p className={cn("pb-1 text-muted-foreground", T.section)}>
        {label}
      </p>
      <ul className="space-y-0.5">
        {lines.map((line, index) => (
          <li
            key={`${index}-${line}`}
            className={cn(
              "whitespace-pre-wrap break-words text-xs leading-snug",
              term && line.toLowerCase().includes(term) && "bg-amber-200 dark:bg-amber-500/30",
            )}
          >
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Where the signed-in employee sits, so the "you" bar can name and reach it. */
function findMyPlacements(model: RosterGridModel) {
  const placements: { key: string; where: string }[] = [];

  model.sections.forEach((section) => {
    section.rows.forEach((row) => {
      row.cells.forEach((cell, index) => {
        if (cell.covered) return;
        const column = section.columns[index];
        cell.people.forEach((person) => {
          if (!person.isMe) return;
          placements.push({
            key: person.key,
            where: column && column.group !== "remark" ? `${row.label} · ${column.label}` : row.label,
          });
        });
      });
    });
  });

  return placements;
}

export default function RosterGrid({ model, search, variant = "page", aside }: Props) {
  const showBands = variant !== "display";
  // Callback refs rather than a lookup by id: cells mount and unmount as the
  // date and shift change, and a stale node would scroll nowhere.
  const myNodes = useRef(new Map<string, HTMLDivElement>());
  const registerMe = useCallback((key: string, node: HTMLDivElement | null) => {
    if (node) myNodes.current.set(key, node);
    else myNodes.current.delete(key);
  }, []);

  const myPlacements = useMemo(() => findMyPlacements(model), [model]);

  const scrollToMe = (key: string) => {
    myNodes.current.get(key)?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
  };

  if (model.total === 0) {
    return <RosterComingSoon />;
  }

  const sectionTables = (list: typeof model.sections) =>
    list.map((section) => (
      <SectionTable key={section.key} section={section} search={search} registerMe={registerMe} />
    ));
  const notesAndUnplaced = (
    <>
      {model.notes.map((bucket) => (
        <NoteBand key={bucket.key} label={bucket.label} lines={bucket.lines} search={search} />
      ))}

      {/* Never silently dropped: a position the grid does not recognise still
          has to reach the screen, or the roster is quietly wrong. */}
      <PeopleBand
        title="Not placed on the grid"
        people={model.unplaced}
        search={search}
        tone="border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30"
      />
    </>
  );

  if (variant === "display") {
    // A wall monitor: the main zone is who is working where (command block,
    // units, tower & support); the extras zone is everything else.  The
    // display's fit arranges the two and sizes the main zone up.
    return (
      <InlineCells.Provider value>
        <div className="rd-flow">
          <div className="rd-main">
            <div className="rd-lane rd-lane-units space-y-3">
              <CommandBand bands={model.supervision} search={search} registerMe={registerMe} />
              {sectionTables(model.sections.slice(0, 1))}
            </div>
            {model.sections.length > 1 && (
              <div className="rd-lane rd-lane-tower space-y-3">{sectionTables(model.sections.slice(1))}</div>
            )}
          </div>
          <div className="rd-extra space-y-3">
            {aside}
            {notesAndUnplaced}
          </div>
        </div>
      </InlineCells.Provider>
    );
  }

  return (
    <InlineCells.Provider value={false}>
      {/* Two lanes: the command block and the main matrix, then everything
          else.  On the page they stack. */}
      <div className="space-y-3">
        <div className="space-y-3">
          {/* The one question most people open this page to answer. */}
          {myPlacements.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 px-2 py-1.5">
              <span className={cn("text-primary", T.section)}>You</span>
              {myPlacements.map((placement) => (
                <button
                  key={placement.key}
                  type="button"
                  onClick={() => scrollToMe(placement.key)}
                  className="rounded border border-primary/40 bg-background px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-primary/10"
                >
                  {placement.where}
                </button>
              ))}
            </div>
          )}

          <CommandBand bands={model.supervision} search={search} registerMe={registerMe} />

          {sectionTables(model.sections.slice(0, 1))}
        </div>

        <div className="space-y-3">
          {sectionTables(model.sections.slice(1))}

          {showBands && model.chips.map((bucket) => (
            <PeopleBand
              key={bucket.key}
              title={bucket.label}
              people={bucket.people}
              search={search}
              tone={
                bucket.key === "SAR"
                  ? "border-emerald-300 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/30"
                  : "border-sky-300 bg-sky-50 dark:border-sky-900 dark:bg-sky-950/30"
              }
            />
          ))}

          {showBands && model.special.map((bucket) => (
            <PeopleBand
              key={bucket.key}
              title={bucket.label}
              people={bucket.people}
              search={search}
            />
          ))}

          {notesAndUnplaced}
        </div>
      </div>
    </InlineCells.Provider>
  );
}
