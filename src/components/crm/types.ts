import type { Person, Company, Deal, TodayRow } from "@/lib/crm/types";
export interface UiRecord
  extends Partial<Person>,
    Partial<Company>,
    Partial<Omit<Deal, "company_id" | "company_name">> {
  id: string;
  name: string;
  people?: UiRecord[];
  deals?: UiRecord[];
  stageEvents?: Array<{
    id: string;
    from_stage: string;
    to_stage: string;
    changed_by: string;
    reason: string;
    undone_at: string | null;
    created_at: string;
  }>;
  next_followup?: string | null;
  followup_status?: string;
  open_values?: Record<string, number>;
  followUps?: TodayRow[];
}
