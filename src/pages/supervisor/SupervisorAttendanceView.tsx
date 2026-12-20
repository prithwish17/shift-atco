import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronLeft, ChevronRight, FileDown, Filter, Loader2, Pencil, RefreshCcw, Search, CalendarCheck, ArrowUpDown } from "lucide-react";
import { format } from "date-fns";
import { DashboardLayout } from "@/components/DashboardLayout";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DUTY_CODES } from "@/hooks/useEmployeeSchedules";
import { useIsMobile } from "@/hooks/use-mobile";
import { Pill } from "@/components/dashboard/Board";
import { cn } from "@/lib/utils";
import { logSupervisorEdit } from "@/lib/supervisorAuditLog";
import { useUsers } from "@/hooks/useUsers";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";

interface AttendanceRow {
  userId: string;
  code: string;
  name: string;
  team: string;
}

interface AttendanceEntry {
  id: string;
  user_id: string;
  attendance_date: string;
  time_in: string | null;
  time_out: string | null;
  comments: string | null;
  status: "present" | "absent" | "late" | "on_leave";
}

const DEFAULT_TEAMS = ["A", "B", "C", "D", "E", "G"];
const ROW_PX = 44;
const DATE_COL_PX = 64;
const ROW_OVERSCAN = 10;
const EDITABLE_ATTENDANCE_CODES = [...DUTY_CODES.map(code => code.toUpperCase()), "P", "OFF", "ABS", "LATE"];

const normalizeTeam = (value: string | null | undefined) => {
  const normalized = (value || "").trim().toUpperCase();
  if (!normalized || normalized === "GENERAL") return "G";
  return normalized;
};

const hasAssignedShift = (value: string | null | undefined) => {
  return Boolean((value || "").trim());
};

const generateDates = (year: number, month: number) => {
  const dates = [];
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(year, month, day);
    dates.push({
      label: date.toLocaleDateString("en-GB", { day: "2-digit", month: "short" }),
      key: format(date, "yyyy-MM-dd"),
      dayOfWeek: date.toLocaleDateString("en-US", { weekday: "short" }),
      isWeekend: date.getDay() === 0 || date.getDay() === 6,
    });
  }
  return dates;
};

const resolveAttendanceCode = (entry?: AttendanceEntry) => {
  if (!entry) return "";
  const code = String(entry.comments || "").trim().toUpperCase();
  if (code) return code;
  if (entry.status === "on_leave") return "OFF";
  if (entry.status === "absent") return "ABS";
  if (entry.status === "late") return "LATE";
  return "P";
};

const getAttendanceColor = (code: string) => {
  switch (code?.toUpperCase()) {
    case "G": return "bg-teal-50 text-teal-800 border-teal-300 dark:bg-teal-900/40 dark:text-teal-200 dark:border-teal-800";
    case "M": return "bg-sky-50 text-sky-800 border-sky-300 dark:bg-sky-900/40 dark:text-sky-200 dark:border-sky-800";
    case "A": return "bg-orange-50 text-orange-800 border-orange-300 dark:bg-orange-900/40 dark:text-orange-200 dark:border-orange-800";
    case "N": return "bg-violet-50 text-violet-800 border-violet-300 dark:bg-violet-900/40 dark:text-violet-200 dark:border-violet-800";
    case "NO": return "bg-fuchsia-50 text-fuchsia-800 border-fuchsia-300 dark:bg-fuchsia-900/40 dark:text-fuchsia-200 dark:border-fuchsia-800";
    case "CO": return "bg-purple-50 text-purple-800 border-purple-300 dark:bg-purple-900/40 dark:text-purple-200 dark:border-purple-800";
    case "LEAVE":
    case "ABS": return "bg-red-50 text-red-800 border-red-300 dark:bg-red-900/40 dark:text-red-200 dark:border-red-800";
    case "SAT":
    case "SUN": return "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-900/40 dark:text-slate-200 dark:border-slate-800";
    case "GO": return "bg-lime-50 text-lime-800 border-lime-300 dark:bg-lime-900/40 dark:text-lime-200 dark:border-lime-800";
    case "CH":
    case "NH": return "bg-cyan-50 text-cyan-800 border-cyan-300 dark:bg-cyan-900/40 dark:text-cyan-200 dark:border-cyan-800";
    case "NA": return "bg-gray-100 text-gray-700 border-gray-300 dark:bg-gray-900/40 dark:text-gray-200 dark:border-gray-800";
    case "A+M":
    case "M+A": return "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-900/40 dark:text-amber-200 dark:border-amber-800";
    case "NO+N":
    case "N+NO": return "bg-indigo-50 text-indigo-800 border-indigo-300 dark:bg-indigo-900/40 dark:text-indigo-200 dark:border-indigo-800";
    case "SL":
    case "TR": return "bg-rose-50 text-rose-800 border-rose-300 dark:bg-rose-900/40 dark:text-rose-200 dark:border-rose-800";
    case "SAT+NO":
    case "SAT+N":
    case "SUN+N":
    case "SUN+M":
    case "SUN+A":
    case "SUN+NO": return "bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-900/40 dark:text-slate-200 dark:border-slate-800";
    case "CO+N":
    case "CO+A":
    case "CO+M": return "bg-purple-50 text-purple-700 border-purple-300 dark:bg-purple-900/40 dark:text-purple-200 dark:border-purple-800";
    case "OFF": return "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-900/40 dark:text-slate-200 dark:border-slate-800";
    case "LATE": return "bg-yellow-50 text-yellow-800 border-yellow-300 dark:bg-yellow-900/40 dark:text-yellow-200 dark:border-yellow-800";
    case "P": return "bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-900/40 dark:text-emerald-200 dark:border-emerald-800";
    default: return "bg-neutral-50 text-neutral-700 border-neutral-300 dark:bg-neutral-900/40 dark:text-neutral-200 dark:border-neutral-800";
  }
};

export default function SupervisorAttendanceView() {
  const now = new Date();
  const isMobile = useIsMobile();
  const [currentYear, setCurrentYear] = useState(now.getFullYear());
  const [currentMonth, setCurrentMonth] = useState(now.getMonth());
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTeams, setSelectedTeams] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState<"name" | "empId" | "team">("name");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [savingCellKey, setSavingCellKey] = useState<string | null>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { users = [], isLoading: usersLoading } = useUsers();

  const dates = useMemo(() => generateDates(currentYear, currentMonth), [currentYear, currentMonth]);
  const startDate = dates[0]?.key;
  const endDate = dates[dates.length - 1]?.key;
  const { data: attendanceEntries = [], isLoading: attendanceLoading } = useQuery({
    queryKey: ["supervisor-attendance-view", startDate, endDate],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("attendance")
        .select("id, user_id, attendance_date, comments, status, time_in, time_out")
        .gte("attendance_date", startDate)
        .lte("attendance_date", endDate)
        .order("attendance_date")
        .order("id");
      if (error) throw error;
      return (data || []) as AttendanceEntry[];
    },
    enabled: !!startDate && !!endDate,
    staleTime: 60 * 1000,
    gcTime: 3 * 60 * 1000,
    refetchOnWindowFocus: true,
  });

  const activeEmployees = useMemo(() => {
    return users.filter(
      (user) =>
        !user.is_hidden &&
        Boolean(user.employee_id) &&
        hasAssignedShift(user.current_shift) &&
        user.role !== "admin"
    );
  }, [users]);

  const attendanceMap = useMemo(() => {
    const map = new Map<string, string>();
    attendanceEntries.forEach((entry) => {
      map.set(`${entry.user_id}|${entry.attendance_date}`, resolveAttendanceCode(entry));
    });
    return map;
  }, [attendanceEntries]);

  const attendanceEntryMap = useMemo(() => {
    const map = new Map<string, AttendanceEntry>();
    attendanceEntries.forEach((entry) => {
      map.set(`${entry.user_id}|${entry.attendance_date}`, entry);
    });
    return map;
  }, [attendanceEntries]);

  const employeeRows = useMemo<AttendanceRow[]>(() => {
    return activeEmployees.map((user) => ({
      userId: user.id,
      code: String(user.employee_id || "").trim().toUpperCase(),
      name: user.full_name || user.employee_id || user.id,
      team: normalizeTeam(user.current_shift),
    }));
  }, [activeEmployees]);

  const teamOptions = useMemo(() => {
    const discovered = new Set(employeeRows.map((row) => row.team).filter((team) => team && team !== "—"));
    const merged = new Set<string>([...DEFAULT_TEAMS, ...Array.from(discovered)]);
    return Array.from(merged).sort((left, right) => left.localeCompare(right));
  }, [employeeRows]);

  useEffect(() => {
    setSelectedTeams((prev) => {
      if (teamOptions.length === 0) return [];
      if (prev.length === 0) return teamOptions;
      const filtered = prev.filter((team) => teamOptions.includes(team));
      return filtered.length > 0 ? filtered : teamOptions;
    });
  }, [teamOptions]);

  const filteredEmployees = useMemo(() => {
    const query = searchQuery.toLowerCase().trim();
    return employeeRows
      .filter((employee) => {
        const matchesSearch = !query || employee.name.toLowerCase().includes(query) || employee.code.toLowerCase().includes(query);
        const matchesTeam = selectedTeams.includes(employee.team);
        return matchesSearch && matchesTeam;
      })
      .sort((left, right) => {
        switch (sortBy) {
          case "name":
            return left.name.localeCompare(right.name);
          case "empId":
            return left.code.localeCompare(right.code);
          case "team":
            return left.team.localeCompare(right.team);
          default:
            return 0;
        }
      });
  }, [employeeRows, searchQuery, selectedTeams, sortBy]);

  const navigateMonth = (direction: "prev" | "next") => {
    let nextMonth = currentMonth;
    let nextYear = currentYear;
    if (direction === "prev") {
      nextMonth -= 1;
      if (nextMonth < 0) {
        nextMonth = 11;
        nextYear -= 1;
      }
    } else {
      nextMonth += 1;
      if (nextMonth > 11) {
        nextMonth = 0;
        nextYear += 1;
      }
    }
    setCurrentMonth(nextMonth);
    setCurrentYear(nextYear);
  };

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["users"] }),
        queryClient.invalidateQueries({ queryKey: ["supervisor-attendance-view"] }),
      ]);
      toast({
        title: "Attendance reloaded",
        description: "Latest attendance records have been loaded from the database.",
      });
    } catch (error) {
      toast({
        title: "Refresh failed",
        description: error instanceof Error ? error.message : "Unable to refresh attendance records.",
        variant: "destructive",
      });
    } finally {
      setIsRefreshing(false);
    }
  }, [queryClient, toast]);

  const monthLabel = new Date(currentYear, currentMonth).toLocaleDateString("en-US", { month: "long", year: "numeric" });

  const handleExportPdf = useCallback(async () => {
    setIsExporting(true);
    try {
      const { default: jsPDF } = await import("jspdf");

      const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();
      const margin = 10;
      const headerHeight = 8;
      const rowHeight = 7;
      const employeeIdWidth = 28;
      const teamWidth = 16;
      const nameWidth = 46;
      const fixedWidth = employeeIdWidth + teamWidth + nameWidth;
      const availableDateWidth = pageWidth - margin * 2 - fixedWidth;
      const dateColumnWidth = 14;
      const datesPerPage = Math.max(1, Math.floor(availableDateWidth / dateColumnWidth));
      const dateChunks = [] as typeof dates[];

      for (let index = 0; index < dates.length; index += datesPerPage) {
        dateChunks.push(dates.slice(index, index + datesPerPage));
      }

      const drawPage = (dateChunk: typeof dates, chunkIndex: number) => {
        if (chunkIndex > 0) {
          doc.addPage();
        }

        doc.setFontSize(15);
        doc.text("Attendance Report", margin, 12);
        doc.setFontSize(9);
        doc.text(
          `Month: ${monthLabel} | Teams: ${selectedTeams.join(", ")} | Employees: ${filteredEmployees.length}`,
          margin,
          18
        );
        doc.text("Source: Live attendance records fetched from backend", margin, 23);

        let currentY = 30;

        const drawTableHeader = () => {
          doc.setFontSize(8);
          doc.setFillColor(241, 245, 249);
          doc.rect(margin, currentY, pageWidth - margin * 2, headerHeight, "F");
          doc.text("Emp ID", margin + 2, currentY + 5);
          doc.text("Team", margin + employeeIdWidth + 2, currentY + 5);
          doc.text("Name", margin + employeeIdWidth + teamWidth + 2, currentY + 5);

          dateChunk.forEach((date, dateIndex) => {
            const x = margin + fixedWidth + dateIndex * dateColumnWidth;
            doc.text(date.label, x + 1, currentY + 3.5);
            doc.text(date.dayOfWeek, x + 2, currentY + 6.5);
          });

          currentY += headerHeight;
        };

        drawTableHeader();

        filteredEmployees.forEach((employee, employeeIndex) => {
          if (currentY + rowHeight > pageHeight - margin) {
            doc.addPage();
            currentY = 12;
            doc.setFontSize(10);
            doc.text(`Attendance Report (${monthLabel})`, margin, currentY);
            currentY += 6;
            drawTableHeader();
          }

          if (employeeIndex % 2 === 0) {
            doc.setFillColor(248, 250, 252);
            doc.rect(margin, currentY, pageWidth - margin * 2, rowHeight, "F");
          }

          doc.setFontSize(8);
          doc.text(employee.code.slice(0, 18), margin + 2, currentY + 4.5);
          doc.text(employee.team, margin + employeeIdWidth + 4, currentY + 4.5);
          doc.text(employee.name.slice(0, 28), margin + employeeIdWidth + teamWidth + 2, currentY + 4.5);

          dateChunk.forEach((date, dateIndex) => {
            const x = margin + fixedWidth + dateIndex * dateColumnWidth;
            const code = attendanceMap.get(`${employee.userId}|${date.key}`) || "-";
            doc.text(code, x + 4, currentY + 4.5);
          });

          currentY += rowHeight;
        });

        doc.setDrawColor(203, 213, 225);
        let x = margin;
        doc.line(x, 30, x, currentY);
        x += employeeIdWidth;
        doc.line(x, 30, x, currentY);
        x += teamWidth;
        doc.line(x, 30, x, currentY);
        x += nameWidth;
        doc.line(x, 30, x, currentY);

        dateChunk.forEach((_, dateIndex) => {
          const lineX = margin + fixedWidth + dateIndex * dateColumnWidth;
          doc.line(lineX, 30, lineX, currentY);
        });

        doc.line(pageWidth - margin, 30, pageWidth - margin, currentY);
      };

      dateChunks.forEach((dateChunk, chunkIndex) => drawPage(dateChunk, chunkIndex));

      doc.save(`attendance_${currentYear}-${String(currentMonth + 1).padStart(2, "0")}.pdf`);
      toast({
        title: "PDF exported",
        description: "Attendance grid has been exported as PDF.",
      });
    } catch (error) {
      toast({
        title: "PDF export failed",
        description: error instanceof Error ? error.message : "Unable to export attendance as PDF.",
        variant: "destructive",
      });
    } finally {
      setIsExporting(false);
    }
  }, [attendanceMap, currentMonth, currentYear, dates, filteredEmployees, monthLabel, selectedTeams, toast]);

  const updateAttendanceMutation = useMutation({
    mutationFn: async ({ userId, dateKey, nextCode }: { userId: string; dateKey: string; nextCode: string }) => {
      const normalizedCode = nextCode.trim().toUpperCase();
      const existingEntry = attendanceEntryMap.get(`${userId}|${dateKey}`);

      if (!normalizedCode) {
        if (!existingEntry) return;

        const { error } = await supabase
          .from("attendance")
          .delete()
          .eq("user_id", userId)
          .eq("attendance_date", dateKey);

        if (error) throw error;
        return;
      }

      const user = await supabase.auth.getUser();
      const markedBy = user.data.user?.id;
      if (!markedBy) {
        throw new Error("Unable to identify the current user for attendance editing.");
      }

      const status = normalizedCode === "ABS"
        ? "absent"
        : normalizedCode === "LATE"
          ? "late"
          : normalizedCode === "OFF"
            ? "on_leave"
            : "present";

      const { error } = await supabase
        .from("attendance")
        .upsert(
          {
            user_id: userId,
            attendance_date: dateKey,
            status,
            comments: normalizedCode,
            marked_by: markedBy,
            time_in: status === "present" || status === "late" ? existingEntry?.time_in || null : null,
            time_out: status === "present" || status === "late" ? existingEntry?.time_out || null : null,
          },
          { onConflict: "user_id,attendance_date" }
        );

      if (error) throw error;
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["supervisor-attendance-view"] });
      queryClient.invalidateQueries({ queryKey: ["attendance"] });
      toast({
        title: "Attendance updated",
        description: "Attendance changes have been saved to the backend.",
      });
      logSupervisorEdit({
        action: variables.nextCode ? "upsert" : "delete",
        table: "attendance",
        description: variables.nextCode
          ? `Marked attendance ${variables.nextCode} for user ${variables.userId} on ${variables.dateKey}`
          : `Deleted attendance for user ${variables.userId} on ${variables.dateKey}`,
        recordId: `${variables.userId}|${variables.dateKey}`,
        after: variables.nextCode ? { status: variables.nextCode } : undefined,
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Attendance update failed",
        description: error instanceof Error ? error.message : "Unable to update attendance.",
        variant: "destructive",
      });
    },
  });

  const handleAttendanceChange = useCallback(async (userId: string, dateKey: string, nextCode: string) => {
    const key = `${userId}|${dateKey}`;
    setSavingCellKey(key);
    try {
      await updateAttendanceMutation.mutateAsync({ userId, dateKey, nextCode });
    } finally {
      setSavingCellKey((current) => (current === key ? null : current));
    }
  }, [updateAttendanceMutation]);

  const toggleTeam = (team: string) => {
    setSelectedTeams((prev) => (prev.includes(team) ? prev.filter((value) => value !== team) : [...prev, team]));
  };

  const toggleAllTeams = () => {
    setSelectedTeams((prev) => (prev.length === teamOptions.length ? [] : [...teamOptions]));
  };

  const isLoading = usersLoading || attendanceLoading;

  const gridRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: filteredEmployees.length,
    getScrollElement: () => gridRef.current,
    estimateSize: () => ROW_PX,
    overscan: ROW_OVERSCAN,
  });

  useEffect(() => {
    if (gridRef.current) gridRef.current.scrollTop = 0;
  }, [currentMonth, currentYear, searchQuery, selectedTeams, sortBy]);

  const today = format(now, "yyyy-MM-dd");
  const employeeWidth = isMobile ? 128 : 236;
  const todayIndex = dates.findIndex(date => date.key === today);
  const tableWidth = employeeWidth + dates.length * DATE_COL_PX;

  return (
    <DashboardLayout role="supervisor">
      <div className="min-w-0 space-y-4 text-sm text-gray-900 md:space-y-6 dark:text-gray-100">
        <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm md:p-5 dark:border-gray-700 dark:bg-gray-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="flex items-center gap-3 text-lg font-semibold md:text-xl">
              <span className="flex size-9 items-center justify-center rounded-full bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-400">
                <CalendarCheck aria-hidden className="size-5" />
              </span>
              View Attendance
            </h1>
            <div className="flex w-full gap-2 sm:w-auto">
              <Button variant="outline" size="icon" aria-label="Refresh attendance" onClick={handleRefresh} disabled={isRefreshing} className="shrink-0 rounded-lg">
                <RefreshCcw className={isRefreshing ? "animate-spin" : ""} />
              </Button>
              <Button variant="outline" onClick={handleExportPdf} disabled={isLoading || isExporting || !filteredEmployees.length} className="flex-1 rounded-lg px-2 text-xs sm:px-4 sm:text-sm">
                {isExporting ? <Loader2 className="animate-spin" /> : <FileDown />} Export PDF
              </Button>
              <Button aria-pressed={isEditing} onClick={() => setIsEditing(prev => !prev)}
                className="flex-1 rounded-lg bg-blue-600 px-2 text-xs text-white hover:bg-blue-700 sm:px-4 sm:text-sm">
                {updateAttendanceMutation.isPending ? <Loader2 className="animate-spin" /> : <Pencil />}
                {isEditing ? "Done" : "Edit"}<span className="hidden sm:inline">{isEditing ? "editing" : "attendance"}</span>
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <label className="relative w-full md:min-w-48 md:flex-1">
              <Search aria-hidden className="absolute left-3 top-3 size-4 text-gray-500" />
              <Input type="search" aria-label="Search employees" placeholder="Find by name or ID" value={searchQuery}
                onChange={event => setSearchQuery(event.target.value)} className="rounded-lg pl-9" />
            </label>
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className="flex-1 rounded-lg px-2 text-xs sm:px-4 sm:text-sm md:flex-none">
                  <Filter /> {selectedTeams.length === teamOptions.length ? "All teams" : `Teams (${selectedTeams.length})`}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="max-h-80 w-52 overflow-auto" align="start">
                <label className="flex min-h-10 cursor-pointer items-center gap-2 border-b text-sm font-medium">
                  <Checkbox checked={selectedTeams.length === teamOptions.length} onCheckedChange={toggleAllTeams} /> Select all
                </label>
                {teamOptions.map(team => (
                  <label key={team} className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
                    <Checkbox checked={selectedTeams.includes(team)} onCheckedChange={() => toggleTeam(team)} /> Team {team}
                  </label>
                ))}
              </PopoverContent>
            </Popover>
            <Select value={sortBy} onValueChange={(value: typeof sortBy) => setSortBy(value)}>
              <SelectTrigger aria-label="Sort employees" className="w-auto flex-1 gap-2 rounded-lg text-xs sm:text-sm md:flex-none">
                <ArrowUpDown aria-hidden className="size-4" /><SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="name">Name</SelectItem>
                <SelectItem value="empId">Employee ID</SelectItem>
                <SelectItem value="team">Team</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </section>

        <section aria-label="Monthly attendance" className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-900">
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 md:p-4">
            <div className="flex w-full items-center justify-between gap-2 sm:w-auto">
              <Button variant="outline" size="icon" aria-label="Previous month" onClick={() => navigateMonth("prev")}><ChevronLeft /></Button>
              <h2 aria-live="polite" className="text-center text-sm font-semibold sm:min-w-36 sm:text-base">{monthLabel}</h2>
              <Button variant="outline" size="icon" aria-label="Next month" onClick={() => navigateMonth("next")}><ChevronRight /></Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Pill tone="blue">{filteredEmployees.length} of {employeeRows.length} employees</Pill>
              {todayIndex >= 0 && (
                <button type="button" className="rounded-md px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-950"
                  onClick={() => gridRef.current?.scrollTo({ left: todayIndex * DATE_COL_PX })}>Today</button>
              )}
            </div>
          </div>
          {isEditing && (
            <p className="bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:bg-amber-900/30 dark:text-amber-200">
              Edits save immediately. Selecting — removes the entry for that day.
            </p>
          )}
          {isLoading ? (
            <div className="space-y-3 p-4">{[0, 1, 2].map(i => <Skeleton key={i} className="h-11 w-full" />)}</div>
          ) : !filteredEmployees.length ? (
            <p className="p-8 text-center text-gray-500 dark:text-gray-400">No employees match the selected teams and search.</p>
          ) : (
            <div ref={gridRef} role="region" aria-label="Attendance by employee and date" tabIndex={0}
              className="max-h-[max(310px,calc(100dvh-355px))] overflow-auto border-y border-gray-200 dark:border-gray-700">
              <div role="table" aria-label={monthLabel} aria-rowcount={filteredEmployees.length + 1} style={{ width: tableWidth }}>
                <div role="row" className="sticky top-0 z-20 flex h-12 border-b border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-800">
                  <div role="columnheader" style={{ width: employeeWidth }} className="sticky left-0 z-10 flex shrink-0 items-center border-r border-gray-200 bg-gray-50 px-3 text-xs font-semibold dark:border-gray-700 dark:bg-gray-800">
                    Employee
                  </div>
                  {dates.map(date => (
                    <div key={date.key} role="columnheader" style={{ width: DATE_COL_PX }}
                      className={cn("flex shrink-0 flex-col items-center justify-center border-r border-gray-200 text-xs dark:border-gray-700",
                        date.isWeekend && "bg-purple-100/70 text-purple-800 dark:bg-purple-900/40 dark:text-purple-200",
                        date.key === today && "bg-blue-600 text-white dark:bg-blue-600 dark:text-white")}>
                      <span className="font-semibold">{date.label}</span>
                      <span className="text-[10px]">{date.dayOfWeek}</span>
                    </div>
                  ))}
                </div>
                <div role="rowgroup" className="relative" style={{ height: rowVirtualizer.getTotalSize() }}>
                  {rowVirtualizer.getVirtualItems().map(({ index, start }) => {
                    const employee = filteredEmployees[index];
                    return (
                      <div key={employee.userId} role="row" aria-rowindex={index + 2}
                        className="absolute inset-x-0 flex border-b border-gray-100 hover:bg-blue-50/50 dark:border-gray-800 dark:hover:bg-blue-900/20"
                        style={{ top: start, height: ROW_PX }}>
                        <div role="rowheader" style={{ width: employeeWidth }} title={`${employee.name} · ${employee.code} · Team ${employee.team}`}
                          className="sticky left-0 z-10 flex shrink-0 flex-col justify-center border-r border-gray-200 bg-white px-2 text-xs md:px-3 dark:border-gray-700 dark:bg-gray-900">
                          <span className="truncate font-semibold">{employee.name}</span>
                          <span className="truncate text-[11px] text-gray-500 dark:text-gray-400">{employee.code} · Team {employee.team}</span>
                        </div>
                        {dates.map(date => {
                          const key = `${employee.userId}|${date.key}`;
                          const code = attendanceMap.get(key) || "";
                          const label = `${employee.name}, ${date.label}`;
                          return (
                            <div role="cell" key={date.key} style={{ width: DATE_COL_PX }}
                              className={cn("flex shrink-0 items-center justify-center border-r border-gray-100 px-1 dark:border-gray-800",
                                date.isWeekend && "bg-purple-50/60 dark:bg-purple-950/20",
                                date.key === today && "bg-blue-50 dark:bg-blue-950/40")}>
                              {isEditing ? (
                                <select aria-label={label} value={code} disabled={savingCellKey === key}
                                  onChange={event => handleAttendanceChange(employee.userId, date.key, event.target.value)}
                                  className={cn("h-9 w-full cursor-pointer appearance-none rounded-md border text-center text-[11px] font-semibold disabled:opacity-60", getAttendanceColor(code))}>
                                  <option value="">—</option>
                                  {code && !EDITABLE_ATTENDANCE_CODES.includes(code) && <option value={code}>{code}</option>}
                                  {EDITABLE_ATTENDANCE_CODES.map(value => <option key={value} value={value}>{value}</option>)}
                                </select>
                              ) : code ? (
                                <span title={`${label} · ${code}`} className={cn("w-full truncate rounded-md py-1.5 text-center text-[11px] font-semibold", getAttendanceColor(code))}>{code}</span>
                              ) : <span className="text-gray-300 dark:text-gray-600">—</span>}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-2 p-3">
            <Pill tone="green">P · Present</Pill>
            <Pill tone="red">ABS · Absent</Pill>
            <Pill tone="amber">LATE · Late</Pill>
            <Pill tone="slate">OFF · On leave</Pill>
          </div>
        </section>
      </div>
    </DashboardLayout>
  );
}
