import { useQuery } from "@tanstack/react-query";
import { parseISO } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { birthDatesFor } from "@/lib/birthdays";

export interface BirthdayPerson {
  id: string;
  full_name: string;
  designation: string | null;
  current_shift: string | null;
}

/** Employees whose birthday is on `today` ("yyyy-MM-dd"), by name. */
export function useTodaysBirthdays(today: string) {
  return useQuery<BirthdayPerson[]>({
    queryKey: ["todays-birthdays", today],
    queryFn: async () => {
      // Name, post and team only: the year of birth (and so the age) is never fetched.
      const { data, error } = await supabase
        .from("profiles")
        .select("id, full_name, designation, current_shift")
        .in("date_of_birth", birthDatesFor(parseISO(today)))
        .neq("is_hidden", true)
        .order("full_name");
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 60 * 60 * 1000,
  });
}
