export type ImportSource =
  | "tracker"
  | "linkedin_connections"
  | "linkedin_messages"
  | "linkedin_invitations"
  | "attio_people"
  | "attio_companies"
  | "attio_deals";
export interface ImportRow {
  key: string;
  name: string;
  company?: string;
  title?: string;
  email?: string;
  linkedin?: string;
  phone?: string;
  category?: string;
  priority?: string;
  notes?: string;
  website?: string;
  stage?: string;
  value_cents?: number;
  currency?: string;
  content?: string;
  sent_at?: string;
  direction?: "in" | "out";
  conversation?: string;
}
