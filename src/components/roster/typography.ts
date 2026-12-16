/**
 * The shift roster's type scale — five steps, the same on a phone and a desktop.
 *
 * Only what a reader looks for first is larger: the date, the shift and the
 * panel heading.  Everything read (names, units, notes) shares one size, and
 * every label shares one smaller size, so nothing competes by accident.
 */
export const ROSTER_TYPE = {
  /** Day numbers and the shift panel heading. */
  hero: "text-base font-bold leading-tight",
  /** Month, shift names, the team on duty. */
  title: "text-[13px] font-semibold leading-tight",
  /** Names, units, notes, search — everything that is read. */
  body: "text-xs leading-snug",
  /** Times, team badges, section headings, column labels. */
  meta: "text-[11px] leading-tight",
  /** Section headings: meta, in capitals. */
  section: "text-[11px] font-semibold uppercase tracking-wide leading-tight",
  /** Small tags: SAR, NOW, "also at". */
  tag: "text-[10px] font-semibold leading-none",
} as const;
