import { useState } from "react";
import { format, parseISO } from "date-fns";
import { Cake, ChevronDown, PartyPopper } from "lucide-react";
import { Board } from "@/components/dashboard/Board";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useTodaysBirthdays, type BirthdayPerson } from "@/hooks/useTodaysBirthdays";
import { getTeamLabel } from "@/lib/proficiency";
import { cn } from "@/lib/utils";

/** Names shown before the rest fold away. */
const VISIBLE_NAMES = 2;

function BirthdayRow({ person }: { person: BirthdayPerson }) {
  const details = [person.designation, person.current_shift ? getTeamLabel(person.current_shift) : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="flex items-baseline justify-between gap-3 py-1.5">
      <span className="min-w-0 break-words text-sm font-medium text-gray-900 dark:text-gray-100">{person.full_name}</span>
      {details ? (
        <span className="shrink-0 text-[11px] text-gray-500 dark:text-gray-400 md:text-xs">{details}</span>
      ) : null}
    </li>
  );
}

/**
 * Today's birthdays: a greeting for the employee whose own birthday it is, and
 * the colleagues who share the day.  Nothing is shown on a day without any.
 */
export function BirthdayBoard({
  today,
  userId,
  userName,
  isOwnBirthday,
}: {
  /** "yyyy-MM-dd" */
  today: string;
  userId?: string;
  userName?: string | null;
  isOwnBirthday: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { data: birthdays = [] } = useTodaysBirthdays(today);
  const colleagues = birthdays.filter((person) => person.id !== userId);
  const hiddenCount = colleagues.length - VISIBLE_NAMES;

  return (
    <>
      {isOwnBirthday && (
        <div className="flex items-center gap-3 rounded-xl border border-pink-200 bg-pink-50 p-4 shadow-sm dark:border-pink-900/60 dark:bg-pink-950/30 md:p-5">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-pink-100 text-pink-600 dark:bg-pink-900/40 dark:text-pink-300">
            <PartyPopper className="size-5" />
          </div>
          <div className="min-w-0">
            <h2 className="break-words text-base font-semibold text-pink-800 dark:text-pink-200 md:text-lg">
              Happy Birthday{userName ? `, ${userName}` : ""}!
            </h2>
            <p className="text-xs text-pink-700 dark:text-pink-300 md:text-sm">Wishing you a wonderful day and a great year ahead.</p>
          </div>
        </div>
      )}

      {colleagues.length > 0 && (
        <Board
          title="Birthdays Today"
          subtitle={format(parseISO(today), "EEE, dd MMM")}
          icon={<Cake />}
          iconClass="bg-pink-100 text-pink-600 dark:bg-pink-900/40 dark:text-pink-400"
          extra={<span className="text-xl font-bold leading-none text-gray-900 dark:text-gray-100 md:text-2xl">{colleagues.length}</span>}
        >
          <Collapsible open={open} onOpenChange={setOpen}>
            <ul>
              {colleagues.slice(0, VISIBLE_NAMES).map((person) => (
                <BirthdayRow key={person.id} person={person} />
              ))}
            </ul>
            {hiddenCount > 0 && (
              <>
                <CollapsibleContent>
                  <ul>
                    {colleagues.slice(VISIBLE_NAMES).map((person) => (
                      <BirthdayRow key={person.id} person={person} />
                    ))}
                  </ul>
                </CollapsibleContent>
                <CollapsibleTrigger className="mt-1 flex items-center gap-1 rounded py-1 text-xs font-medium text-pink-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-pink-500 dark:text-pink-300">
                  {open ? "Show less" : `Show ${hiddenCount} more`}
                  <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} />
                </CollapsibleTrigger>
              </>
            )}
          </Collapsible>
        </Board>
      )}
    </>
  );
}
