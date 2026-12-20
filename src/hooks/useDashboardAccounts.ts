import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";

export interface DashboardAccount {
  id: string;
  employee_id: string;
  full_name: string;
  designation: string | null;
  role: string | null;
  approved: boolean;
  is_admin: boolean;
  missing: boolean;
  last_sign_in_at: string | null;
  login: "disabled" | "enabled" | "restricted" | "unregistered";
}

export function useDashboardAccounts() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["users", "admin-dashboard", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("admin_dashboard_accounts");
      if (error) throw error;
      return data as unknown as DashboardAccount[];
    },
  });
}

export function loginLabel(account: DashboardAccount) {
  if (account.login === "disabled") return "Login disabled";
  if (account.login === "restricted") return "Restricted elsewhere";
  if (account.login === "unregistered") return "No login";
  return account.approved ? "Login enabled" : "Pending approval";
}
