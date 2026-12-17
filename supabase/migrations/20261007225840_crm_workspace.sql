-- CRM workspace: source metadata, deterministic follow-ups, budgeted AI,
-- pipeline and durable internal actions. Sync remains disabled by default.
ALTER TABLE crm_review_items DROP CONSTRAINT IF EXISTS crm_review_items_kind_check;
ALTER TABLE crm_review_items ADD CONSTRAINT crm_review_items_kind_check CHECK(kind IN ('identity_match','unknown_texter','deal_choice','date_choice','source_parse'));
ALTER TABLE crm_settings ADD COLUMN IF NOT EXISTS ai_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE crm_settings ADD COLUMN IF NOT EXISTS proactive_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE crm_settings ADD COLUMN IF NOT EXISTS stages JSONB NOT NULL DEFAULT '[{"key": "exploring", "label": "Exploring", "kind": "open"}, {"key": "meeting", "label": "Meeting", "kind": "open"}, {"key": "proposal", "label": "Proposal", "kind": "open"}, {"key": "trial", "label": "Trial", "kind": "open"}, {"key": "customer", "label": "Customer", "kind": "won"}, {"key": "parked", "label": "Parked", "kind": "parked"}, {"key": "not_a_fit", "label": "Not a fit", "kind": "lost"}]'::jsonb;
ALTER TABLE crm_sync_state ADD COLUMN IF NOT EXISTS backfill_before DATE;
ALTER TABLE crm_sync_state ADD COLUMN IF NOT EXISTS gmail_reconcile_generation UUID;
ALTER TABLE crm_sync_state ADD COLUMN IF NOT EXISTS calendar_full_sync BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE crm_sync_state ADD COLUMN IF NOT EXISTS calendar_window_after TIMESTAMPTZ;
ALTER TABLE crm_sync_state ADD COLUMN IF NOT EXISTS calendar_window_before TIMESTAMPTZ;
ALTER TABLE crm_sync_state ADD COLUMN IF NOT EXISTS calendar_window_refreshed_at TIMESTAMPTZ;
ALTER TABLE crm_sync_state ADD COLUMN IF NOT EXISTS last_run_at TIMESTAMPTZ;
ALTER TABLE crm_sync_state ADD COLUMN IF NOT EXISTS draft_generation UUID;
ALTER TABLE crm_sync_state ADD COLUMN IF NOT EXISTS draft_page_token TEXT;
CREATE TABLE IF NOT EXISTS crm_drafts (
 user_id UUID NOT NULL REFERENCES public.users(id), id TEXT NOT NULL, generation UUID NOT NULL,
 recipients TEXT[] NOT NULL DEFAULT '{}', PRIMARY KEY(user_id,id)
);
ALTER TABLE crm_companies ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE crm_companies ADD COLUMN IF NOT EXISTS logo_url TEXT;
ALTER TABLE crm_companies ADD COLUMN IF NOT EXISTS summary_input_hash TEXT;
ALTER TABLE crm_people ADD COLUMN IF NOT EXISTS merged_into UUID;
ALTER TABLE crm_people ADD COLUMN IF NOT EXISTS draft_ids TEXT[] NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS crm_deals (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 name TEXT NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 300), company_id UUID NOT NULL,
 stage TEXT NOT NULL DEFAULT 'exploring', value_cents BIGINT CHECK(value_cents>=0), currency TEXT NOT NULL DEFAULT 'USD' CHECK(length(currency)=3),
 close_on DATE, next_step TEXT, next_step_on DATE, notes TEXT NOT NULL DEFAULT '', lost_reason TEXT,
 ai_summary TEXT, ai_summary_at TIMESTAMPTZ, summary_input_hash TEXT,
 stage_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(), stage_user_changed_at TIMESTAMPTZ, stage_evidence_at TIMESTAMPTZ,
 revision INTEGER NOT NULL DEFAULT 0, locked_fields TEXT[] NOT NULL DEFAULT '{}', source TEXT NOT NULL DEFAULT 'manual', archived_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id),
 FOREIGN KEY(user_id,company_id) REFERENCES crm_companies(user_id,id)
);
CREATE TABLE IF NOT EXISTS crm_conversations (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 channel TEXT NOT NULL CHECK(channel IN ('email','linkedin','text')), external_id TEXT NOT NULL,
 subject TEXT NOT NULL DEFAULT '', first_message_at TIMESTAMPTZ, last_message_at TIMESTAMPTZ,
 last_inbound_at TIMESTAMPTZ,last_outbound_at TIMESTAMPTZ,last_direction TEXT CHECK(last_direction IN ('in','out')),
 message_count INTEGER NOT NULL DEFAULT 0, human_outbound_count INTEGER NOT NULL DEFAULT 0,
 is_business BOOLEAN, relationship_hint TEXT, ai_label TEXT, ai_summary TEXT, needs_reply BOOLEAN,
 wait_until DATE, wait_reason TEXT, ai_status TEXT NOT NULL DEFAULT 'pending' CHECK(ai_status IN ('pending','done','failed','skipped')),
 ai_attempts INTEGER NOT NULL DEFAULT 0, ai_next_attempt_at TIMESTAMPTZ, ai_last_error TEXT, ai_input_hash TEXT,ai_version TEXT, ai_updated_at TIMESTAMPTZ,
 source_version TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL DEFAULT 'none', due_on DATE,next_transition_at TIMESTAMPTZ,followup_cycle_started_at TIMESTAMPTZ,
 nudge_number INTEGER NOT NULL DEFAULT 0,snoozed_until DATE,snoozed_at TIMESTAMPTZ,wait_based_on TIMESTAMPTZ,closed_at TIMESTAMPTZ,closed_reason TEXT,
 hidden BOOLEAN NOT NULL DEFAULT false,hidden_by_user BOOLEAN NOT NULL DEFAULT false,archived_at TIMESTAMPTZ,
 deal_id UUID,deal_link_source TEXT CHECK(deal_link_source IN ('rule','ai','user')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id),
 UNIQUE(user_id,channel,external_id),
 FOREIGN KEY(user_id,deal_id) REFERENCES crm_deals(user_id,id)
);
CREATE TABLE IF NOT EXISTS crm_messages (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 conversation_id UUID NOT NULL,channel TEXT NOT NULL CHECK(channel IN ('email','linkedin','text')),
 external_id TEXT NOT NULL,direction TEXT NOT NULL CHECK(direction IN ('in','out')),sent_at TIMESTAMPTZ NOT NULL,
 from_value TEXT NOT NULL,to_values TEXT[] NOT NULL DEFAULT '{}',subject TEXT NOT NULL DEFAULT '',body_text TEXT,
 message_kind TEXT NOT NULL DEFAULT 'human' CHECK(message_kind IN ('human','out_of_office','delivery_report','automated','unknown')),
 source_available BOOLEAN NOT NULL DEFAULT true,excluded_reason TEXT,source_version TEXT NOT NULL,
 source_thread_id TEXT,provenance TEXT NOT NULL DEFAULT 'source',CHECK(channel<>'email' OR body_text IS NULL),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id),
 UNIQUE(user_id,channel,external_id),
 FOREIGN KEY(user_id,conversation_id) REFERENCES crm_conversations(user_id,id)
);
CREATE TABLE IF NOT EXISTS crm_meetings (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 google_event_id TEXT NOT NULL,title TEXT NOT NULL DEFAULT '',starts_at TIMESTAMPTZ NOT NULL,ends_at TIMESTAMPTZ NOT NULL,
 status TEXT NOT NULL,organizer_email TEXT,attendee_emails TEXT[] NOT NULL DEFAULT '{}',eligible BOOLEAN NOT NULL DEFAULT false,
 sync_generation UUID,source_version TEXT NOT NULL,prep_summary TEXT,prep_input_hash TEXT,prep_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id),
 UNIQUE(user_id,google_event_id)
);
ALTER TABLE crm_meetings ADD COLUMN IF NOT EXISTS deal_id UUID;
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='crm_meeting_deal_owner') THEN
 ALTER TABLE crm_meetings ADD CONSTRAINT crm_meeting_deal_owner FOREIGN KEY(user_id,deal_id) REFERENCES crm_deals(user_id,id);
END IF; END $$;
CREATE TABLE IF NOT EXISTS crm_activities (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 kind TEXT NOT NULL CHECK(kind IN ('note','call','meeting','text','other','fireflies')),
 occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 30000),
 company_id UUID,deal_id UUID, external_id TEXT,source TEXT NOT NULL DEFAULT 'manual' ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id),
 UNIQUE(user_id,source,external_id),
 FOREIGN KEY(user_id,deal_id) REFERENCES crm_deals(user_id,id)
);
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='crm_activity_company_owner') THEN
 ALTER TABLE crm_activities ADD CONSTRAINT crm_activity_company_owner FOREIGN KEY(user_id,company_id) REFERENCES crm_companies(user_id,id);
END IF; END $$;
CREATE TABLE IF NOT EXISTS crm_conversation_people(user_id UUID NOT NULL REFERENCES public.users(id),conversation_id UUID NOT NULL,person_id UUID NOT NULL,role TEXT NOT NULL DEFAULT 'participant',created_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(user_id,conversation_id,person_id),FOREIGN KEY(user_id,conversation_id) REFERENCES crm_conversations(user_id,id),FOREIGN KEY(user_id,person_id) REFERENCES crm_people(user_id,id));
CREATE TABLE IF NOT EXISTS crm_meeting_people(user_id UUID NOT NULL REFERENCES public.users(id),meeting_id UUID NOT NULL,person_id UUID NOT NULL,role TEXT NOT NULL DEFAULT 'participant',created_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(user_id,meeting_id,person_id),FOREIGN KEY(user_id,meeting_id) REFERENCES crm_meetings(user_id,id),FOREIGN KEY(user_id,person_id) REFERENCES crm_people(user_id,id));
CREATE TABLE IF NOT EXISTS crm_activity_people(user_id UUID NOT NULL REFERENCES public.users(id),activity_id UUID NOT NULL,person_id UUID NOT NULL,role TEXT NOT NULL DEFAULT 'participant',created_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(user_id,activity_id,person_id),FOREIGN KEY(user_id,activity_id) REFERENCES crm_activities(user_id,id),FOREIGN KEY(user_id,person_id) REFERENCES crm_people(user_id,id));
CREATE TABLE IF NOT EXISTS crm_deal_people(user_id UUID NOT NULL REFERENCES public.users(id),deal_id UUID NOT NULL,person_id UUID NOT NULL,role TEXT NOT NULL DEFAULT 'participant',created_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(user_id,deal_id,person_id),FOREIGN KEY(user_id,deal_id) REFERENCES crm_deals(user_id,id),FOREIGN KEY(user_id,person_id) REFERENCES crm_people(user_id,id));
CREATE TABLE IF NOT EXISTS crm_followup_actions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 kind TEXT NOT NULL CHECK(kind IN ('resume_contact','meeting_recap')),conversation_id UUID,meeting_id UUID,
 source_key TEXT NOT NULL,due_on DATE NOT NULL,status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','done','cancelled')),
 completed_at TIMESTAMPTZ,completed_by_message_id UUID,revision INTEGER NOT NULL DEFAULT 0,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id),
 UNIQUE(user_id,kind,source_key),
 FOREIGN KEY(user_id,conversation_id) REFERENCES crm_conversations(user_id,id),
 FOREIGN KEY(user_id,meeting_id) REFERENCES crm_meetings(user_id,id),
 FOREIGN KEY(user_id,completed_by_message_id) REFERENCES crm_messages(user_id,id)
);
CREATE OR REPLACE FUNCTION crm_followup_revision() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$ BEGIN NEW.revision=OLD.revision+1; NEW.updated_at=clock_timestamp(); RETURN NEW; END $$;
DROP TRIGGER IF EXISTS crm_followup_revision ON crm_followup_actions;
CREATE TRIGGER crm_followup_revision BEFORE UPDATE ON crm_followup_actions FOR EACH ROW EXECUTE FUNCTION crm_followup_revision();
CREATE TABLE IF NOT EXISTS crm_deal_stage_events (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 deal_id UUID NOT NULL,from_stage TEXT NOT NULL,to_stage TEXT NOT NULL,
 changed_by TEXT NOT NULL CHECK(changed_by IN ('user','ai','import')),reason TEXT,conversation_id UUID,
 source_key TEXT,applied_revision INTEGER NOT NULL,undone_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id),
 UNIQUE(user_id,deal_id,source_key),
 FOREIGN KEY(user_id,deal_id) REFERENCES crm_deals(user_id,id),
 FOREIGN KEY(user_id,conversation_id) REFERENCES crm_conversations(user_id,id)
);
CREATE TABLE IF NOT EXISTS crm_external_refs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 source TEXT NOT NULL,external_key TEXT NOT NULL,record_type TEXT NOT NULL CHECK(record_type IN ('person','company','deal','conversation')),record_id UUID NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id),
 UNIQUE(user_id,source,external_key)
);
CREATE TABLE IF NOT EXISTS crm_ai_usage (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 budget_day DATE NOT NULL,purpose TEXT NOT NULL,provider TEXT NOT NULL DEFAULT 'openai' CHECK(provider='openai'),model TEXT NOT NULL DEFAULT 'gpt-6-luna' CHECK(model='gpt-6-luna'),
 status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved','measured','unknown')),reserved_cost_usd NUMERIC(12,8) NOT NULL CHECK(reserved_cost_usd>=0),
 actual_cost_usd NUMERIC(12,8),input_tokens INTEGER,output_tokens INTEGER,started_at TIMESTAMPTZ NOT NULL DEFAULT now(),completed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id)
);
CREATE TABLE IF NOT EXISTS crm_test_runs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 model TEXT NOT NULL DEFAULT 'gpt-6-luna',prompt_version TEXT NOT NULL,schema_version TEXT NOT NULL,
 source_ids JSONB NOT NULL DEFAULT '[]',results JSONB NOT NULL DEFAULT '[]',status TEXT NOT NULL DEFAULT 'sampling' CHECK(status IN ('sampling','running','complete','failed')),
 next_item INTEGER NOT NULL DEFAULT 0,sample_page_token TEXT,sample_scanned INTEGER NOT NULL DEFAULT 0,reviewed_at TIMESTAMPTZ,
 sample_queue JSONB NOT NULL DEFAULT '[]',sample_seen JSONB NOT NULL DEFAULT '[]',sample_exhausted BOOLEAN NOT NULL DEFAULT false,
 lock_owner UUID,lock_until TIMESTAMPTZ,started_at TIMESTAMPTZ NOT NULL DEFAULT now(),completed_at TIMESTAMPTZ,error_code TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id)
);
CREATE TABLE IF NOT EXISTS crm_agent_runs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 conversation_key TEXT NOT NULL,trigger_key TEXT NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','done','failed','needs_review')),
 input JSONB NOT NULL DEFAULT '{}',result_refs JSONB NOT NULL DEFAULT '{}',attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 lock_owner UUID,lock_until TIMESTAMPTZ,started_at TIMESTAMPTZ,completed_at TIMESTAMPTZ,error_code TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id),
 UNIQUE(user_id,trigger_key)
);
CREATE TABLE IF NOT EXISTS crm_action_receipts (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 action_key TEXT NOT NULL,action TEXT NOT NULL,result JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id),
 UNIQUE(user_id,action_key)
);
CREATE TABLE IF NOT EXISTS crm_templates (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 200),subject TEXT NOT NULL DEFAULT '',body TEXT NOT NULL CHECK(length(body)<=30000),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,id)
);
CREATE INDEX IF NOT EXISTS crm_messages_conversation ON crm_messages(user_id,conversation_id,sent_at,id);
CREATE INDEX IF NOT EXISTS crm_conversation_today ON crm_conversations(user_id,next_transition_at,id) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS crm_meeting_window ON crm_meetings(user_id,starts_at,id);
CREATE INDEX IF NOT EXISTS crm_usage_day ON crm_ai_usage(user_id,budget_day);
CREATE INDEX IF NOT EXISTS crm_deal_board ON crm_deals(user_id,stage,id) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS crm_people_email_lookup ON crm_person_identities(user_id,kind,value);
CREATE INDEX IF NOT EXISTS crm_conversation_people_person ON crm_conversation_people(user_id,person_id,conversation_id);
CREATE INDEX IF NOT EXISTS crm_meeting_people_person ON crm_meeting_people(user_id,person_id,meeting_id);
CREATE INDEX IF NOT EXISTS crm_activity_people_person ON crm_activity_people(user_id,person_id,activity_id);
CREATE INDEX IF NOT EXISTS crm_deal_people_person ON crm_deal_people(user_id,person_id,deal_id);
DO $$ DECLARE t TEXT; BEGIN
 FOREACH t IN ARRAY ARRAY['crm_drafts','crm_deals','crm_conversations','crm_messages','crm_meetings','crm_activities','crm_conversation_people','crm_meeting_people','crm_activity_people','crm_deal_people','crm_followup_actions','crm_deal_stage_events','crm_external_refs','crm_ai_usage','crm_test_runs','crm_agent_runs','crm_action_receipts','crm_templates'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON %I FROM PUBLIC',t);
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN EXECUTE format('REVOKE ALL ON %I FROM anon',t); END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN EXECUTE format('REVOKE ALL ON %I FROM authenticated',t); END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='crm_owner') THEN
 EXECUTE format('CREATE POLICY crm_owner ON %I USING (user_id::text=current_setting(%L,true)) WITH CHECK(user_id::text=current_setting(%L,true))',t,'motion.crm_user_id','motion.crm_user_id');
 END IF;
 END LOOP;
END $$;

ALTER TABLE crm_companies ADD COLUMN IF NOT EXISTS summary_checked_at TIMESTAMPTZ;
ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS summary_checked_at TIMESTAMPTZ;
