-- CRM milestone 1. No callers/schedules or production migration are enabled here.
-- NextAuth public.users.id is UUID, not Supabase auth.users.
CREATE TABLE IF NOT EXISTS public.crm_companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id),
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 300),
  category TEXT, priority TEXT CHECK (priority IN ('top10','high','medium','explore')),
  website TEXT, notes TEXT NOT NULL DEFAULT '', ai_summary TEXT, ai_summary_at TIMESTAMPTZ,
  locked_fields TEXT[] NOT NULL DEFAULT '{}',
  source TEXT NOT NULL CHECK (source IN ('sync','import','manual','calendar','linkedin','voice')),
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, id)
);
CREATE TABLE IF NOT EXISTS public.crm_people (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id),
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 300), normalized_name TEXT NOT NULL,
  title TEXT, company_id UUID,
  relationship TEXT CHECK (relationship IN ('prospect','customer','partner','funder','vendor','personal','other')),
  category TEXT, priority TEXT CHECK (priority IN ('top10','high','medium','explore')),
  notes TEXT NOT NULL DEFAULT '', hidden BOOLEAN NOT NULL DEFAULT true,
  hidden_reason TEXT CHECK (hidden_reason IN ('unclassified','personal','never_track','user')),
  locked_fields TEXT[] NOT NULL DEFAULT '{}',
  source TEXT NOT NULL CHECK (source IN ('sync','import','manual','calendar','linkedin','voice')),
  last_contact_at TIMESTAMPTZ, last_inbound_at TIMESTAMPTZ, last_outbound_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, id),
  FOREIGN KEY (user_id, company_id) REFERENCES public.crm_companies(user_id, id)
);
CREATE INDEX IF NOT EXISTS crm_people_name_idx ON public.crm_people(user_id, normalized_name);
CREATE INDEX IF NOT EXISTS crm_people_company_idx ON public.crm_people(user_id, company_id);
CREATE INDEX IF NOT EXISTS crm_people_list_idx ON public.crm_people(user_id, created_at, id);
CREATE TABLE IF NOT EXISTS public.crm_person_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
  person_id UUID NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('email','linkedin','phone')),
  value TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 2048),
  is_primary BOOLEAN NOT NULL DEFAULT false, source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, kind, value),
  FOREIGN KEY (user_id, person_id) REFERENCES public.crm_people(user_id, id)
);
CREATE INDEX IF NOT EXISTS crm_identities_person_idx ON public.crm_person_identities(user_id, person_id);
CREATE TABLE IF NOT EXISTS public.crm_company_domains (
  user_id UUID NOT NULL REFERENCES public.users(id), domain TEXT NOT NULL, company_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, domain),
  FOREIGN KEY (user_id, company_id) REFERENCES public.crm_companies(user_id, id)
);
CREATE INDEX IF NOT EXISTS crm_domains_company_idx ON public.crm_company_domains(user_id, company_id);
CREATE TABLE IF NOT EXISTS public.crm_review_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
  kind TEXT NOT NULL CHECK (kind IN ('identity_match','unknown_texter')),
  source_key TEXT NOT NULL, payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, kind, source_key)
);
CREATE TABLE IF NOT EXISTS public.crm_never_track (
  user_id UUID NOT NULL REFERENCES public.users(id),
  kind TEXT NOT NULL CHECK (kind IN ('email','domain')), value TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, kind, value)
);
CREATE TABLE IF NOT EXISTS public.crm_settings (
  user_id UUID PRIMARY KEY REFERENCES public.users(id), sync_enabled BOOLEAN NOT NULL DEFAULT false,
  test_drive_done_at TIMESTAMPTZ,
  rhythm_days INTEGER[] NOT NULL DEFAULT '{4,7,14}', gone_quiet_days INTEGER NOT NULL DEFAULT 90,
  backfill_months INTEGER NOT NULL DEFAULT 12 CHECK (backfill_months BETWEEN 1 AND 120),
  ai_provider TEXT NOT NULL DEFAULT 'openai' CHECK (ai_provider = 'openai'),
  ai_model TEXT NOT NULL DEFAULT 'gpt-6-luna' CHECK (ai_model = 'gpt-6-luna'),
  ai_daily_limit INTEGER NOT NULL DEFAULT 3000 CHECK (ai_daily_limit >= 0),
  ai_daily_budget_usd NUMERIC(12,6) NOT NULL DEFAULT 1 CHECK (ai_daily_budget_usd >= 0),
  ai_max_input_tokens INTEGER NOT NULL DEFAULT 8192 CHECK (ai_max_input_tokens > 0),
  ai_max_output_tokens INTEGER NOT NULL DEFAULT 2048 CHECK (ai_max_output_tokens > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (NOT sync_enabled OR test_drive_done_at IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS public.crm_sync_state (
  user_id UUID PRIMARY KEY REFERENCES public.users(id),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  gmail_history_id TEXT, gmail_history_page_token TEXT, gmail_recovery_history_id TEXT,
  gmail_last_sync_at TIMESTAMPTZ,
  backfill_status TEXT NOT NULL DEFAULT 'not_started' CHECK (backfill_status IN ('not_started','running','done','failed')),
  backfill_page_token TEXT, backfill_after DATE,
  calendar_sync_token TEXT, calendar_page_token TEXT, calendar_sync_generation UUID,
  calendar_last_sync_at TIMESTAMPTZ,
  lock_owner UUID, lock_until TIMESTAMPTZ, last_error TEXT, last_error_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((lock_owner IS NULL) = (lock_until IS NULL))
);
CREATE TABLE IF NOT EXISTS public.crm_sync_work (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES public.users(id),
  source TEXT NOT NULL CHECK (source IN ('gmail','calendar')),
  external_id TEXT NOT NULL CHECK (length(external_id) BETWEEN 1 AND 1024),
  source_version TEXT NOT NULL CHECK (length(source_version) BETWEEN 1 AND 1024),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','retry','review')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, source, external_id, source_version)
);
CREATE INDEX IF NOT EXISTS crm_work_due_idx ON public.crm_sync_work(user_id, next_attempt_at, id)
  WHERE status IN ('pending','retry');
-- Motion uses NextAuth, not Supabase JWTs. Deny browser Data API roles explicitly.
-- The deployed DB owner can bypass RLS: stores also scope every query and use
-- compound foreign keys. The policy protects future non-bypass server roles.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['crm_companies','crm_people','crm_person_identities','crm_company_domains',
    'crm_review_items','crm_never_track','crm_settings','crm_sync_state','crm_sync_work'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', t);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'crm_owner') THEN
      EXECUTE format('CREATE POLICY crm_owner ON public.%I USING (user_id::text = nullif(current_setting(''motion.crm_user_id'', true), '''')) WITH CHECK (user_id::text = nullif(current_setting(''motion.crm_user_id'', true), ''''))', t);
    END IF;
  END LOOP;
END $$;
