export type ScheduleEmployee = { code: string; name: string; team: string };
export type ColumnFilters = Record<string, ReadonlySet<string>>;

// An absent filter includes all values. An empty set deliberately matches none.
export function columnValue(employee: ScheduleEmployee, column: string, duties: Map<string, string>) {
    if (column === "code" || column === "name" || column === "team") return employee[column];
    return duties.get(`${employee.code}|${column}`) || "";
}

export function employeeFilter(filters: ColumnFilters, duties: Map<string, string>, search: string) {
    const query = search.trim().toLowerCase();
    const entries = Object.entries(filters);
    return (employee: ScheduleEmployee) =>
        (!query || employee.name.toLowerCase().includes(query) || employee.code.toLowerCase().includes(query)) &&
        entries.every(([column, values]) => values.has(columnValue(employee, column, duties)));
}

export function withoutDateFilters(filters: ColumnFilters) {
    return Object.fromEntries(Object.entries(filters).filter(([key]) =>
        key === "team" || key === "name" || key === "code"));
}
