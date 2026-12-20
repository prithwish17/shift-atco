import { useMemo, useState, type ReactNode } from "react";
import { Filter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { columnValue, type ScheduleEmployee } from "./scheduleFilters";

interface Props {
    column: string;
    label: string;
    selected?: ReadonlySet<string>;
    employees: ScheduleEmployee[];
    duties: Map<string, string>;
    teams: string[];
    onApply: (column: string, values?: ReadonlySet<string>) => void;
    children?: ReactNode;
    toolbar?: boolean;
}

export function ScheduleColumnFilter(props: Props) {
    const [open, setOpen] = useState(false);
    const { label, selected, children, toolbar } = props;
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                {toolbar ? (
                    <Button variant="outline" size="sm" className="gap-2">
                        <Filter className="h-4 w-4" /> Team Filter {selected && `(${selected.size})`}
                    </Button>
                ) : (
                    <button type="button" aria-label={`Filter by ${label}${selected ? " (active)" : ""}`}
                        title={`Filter by ${label}`}
                        className={`flex h-full w-full items-center justify-center gap-1 text-xs font-semibold hover:bg-primary/10 focus-visible:outline-offset-[-2px] ${selected ? "bg-primary/10 text-primary" : ""}`}>
                        {children}
                        <Filter className="size-3.5 shrink-0" fill={selected ? "currentColor" : "none"} />
                    </button>
                )}
            </PopoverTrigger>
            <PopoverContent align="start" collisionPadding={8} className="w-64 p-3">
                {open && <FilterMenu {...props} close={() => setOpen(false)} />}
            </PopoverContent>
        </Popover>
    );
}

// Only collect distinct values for the open column, never for the entire month.
function FilterMenu({ column, label, selected, employees, duties, teams, onApply, close }: Props & { close: () => void }) {
    const options = useMemo(() => {
        if (column === "team") return teams;
        const values = new Set(employees.map(emp => columnValue(emp, column, duties)));
        return [...values].sort((a, b) => a.localeCompare(b));
    }, [column, employees, duties, teams]);
    const [draft, setDraft] = useState(() => new Set(selected ?? options));
    const [search, setSearch] = useState("");
    const display = (value: string) => column === "team" ? `Team ${value}` : value || "(Blanks)";
    const visible = options.filter(value => display(value).toLowerCase().includes(search.trim().toLowerCase()));
    const change = (values: string[], checked: boolean) => {
        const next = new Set(draft);
        for (const value of values) {
            if (checked) next.add(value);
            else next.delete(value);
        }
        setDraft(next);
    };
    return (
        <div className="space-y-2 text-sm">
            <div className="font-semibold">Filter by {label}</div>
            <Input aria-label="Search values" placeholder="Search values" value={search}
                onChange={event => setSearch(event.target.value)} className="h-8" />
            <div className="flex gap-3 text-xs text-primary">
                <button type="button" onClick={() => change(visible, true)}>Select all</button>
                <button type="button" onClick={() => change(visible, false)}>Clear</button>
            </div>
            <div className="max-h-[min(32vh,15rem)] overflow-y-auto border-y py-1">
                {!visible.length && <p className="text-muted-foreground">No matching values</p>}
                {visible.map(value => (
                    <label key={value} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-muted">
                        <input type="checkbox" checked={draft.has(value)}
                            onChange={event => change([value], event.target.checked)} />
                        {display(value)}
                    </label>
                ))}
            </div>
            <div className="flex justify-between">
                <Button size="sm" variant="ghost" onClick={() => { onApply(column); close(); }}>Reset</Button>
                <Button size="sm" onClick={() => {
                    onApply(column, options.every(value => draft.has(value)) ? undefined : draft);
                    close();
                }}>Apply</Button>
            </div>
        </div>
    );
}
