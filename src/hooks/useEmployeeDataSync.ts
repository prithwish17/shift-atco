import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { invokeEdgeFunction } from "@/lib/invokeEdgeFunction";

export function useEmployeeDataApiUrl() {
    return useQuery({
        queryKey: ["app-settings", "employee_data_webapp_url"],
        queryFn: async () => {
            const { data, error } = await supabase
                .from("app_settings" as any)
                .select("value")
                .eq("key", "employee_data_webapp_url")
                .maybeSingle();

            if (error) throw error;
            return ((data as any)?.value as string) || "";
        },
    });
}

export function useSyncEmployeeData() {
    const qc = useQueryClient();

    return useMutation({
        mutationFn: async () => invokeEdgeFunction<Record<string, number>>("fetch-employee-data"),
        onSuccess: async (result: any) => {
            await qc.invalidateQueries({ queryKey: ["users"] });
            await qc.invalidateQueries({ queryKey: ["profile"] });
            const parts: string[] = [];
            if (result?.total) parts.push(`${result.total} employees processed`);
            if (result?.newEmployeesCreated) parts.push(`${result.newEmployeesCreated} new registered`);
            if (result?.designationUpdated) parts.push(`${result.designationUpdated} designations updated`);
            if (result?.missingEmployees) parts.push(`${result.missingEmployees} missing from API`);
            toast.success(`Employee data synced${parts.length ? ` (${parts.join(", ")})` : ""}`);
        },
        onError: (err: Error) => {
            toast.error(err.message || "Failed to sync employee data");
        },
    });
}
