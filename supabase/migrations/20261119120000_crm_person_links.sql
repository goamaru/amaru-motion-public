-- A line between two people on the Map: an introduction (from = the
-- introducer, to = the person introduced) or a "knows" line (no direction;
-- stored smaller id first).
CREATE TABLE IF NOT EXISTS public.crm_person_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id),
  kind TEXT NOT NULL CHECK (kind IN ('intro','knows')),
  from_person_id UUID NOT NULL,
  to_person_id UUID NOT NULL,
  stage TEXT CHECK (stage IN ('offered','asked','asking','introduced','met')),
  offered_on DATE,
  introduced_on DATE,
  met_on DATE,
  stage_set_at TIMESTAMPTZ,
  thanked TEXT CHECK (thanked IN ('yes','no')),
  thanked_on DATE,
  note TEXT CHECK (note IS NULL OR length(note) <= 140),
  source TEXT NOT NULL CHECK (source IN ('user','ai')),
  source_conversation_id UUID,
  -- The names the reader found this introduction under (normalised), so a
  -- re-read still finds the line after a merge or a rename.
  found_names TEXT[] NOT NULL DEFAULT '{}',
  removed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, id),
  UNIQUE (user_id, kind, from_person_id, to_person_id),
  CHECK (from_person_id <> to_person_id),
  CHECK ((kind = 'intro') = (stage IS NOT NULL)),
  CHECK (kind <> 'knows' OR from_person_id < to_person_id),
  FOREIGN KEY (user_id, from_person_id) REFERENCES public.crm_people(user_id, id),
  FOREIGN KEY (user_id, to_person_id) REFERENCES public.crm_people(user_id, id),
  FOREIGN KEY (user_id, source_conversation_id) REFERENCES public.crm_conversations(user_id, id)
);
CREATE INDEX IF NOT EXISTS crm_person_links_to ON public.crm_person_links (user_id, to_person_id);

-- Conversations waiting for the introduction reader, or read by it.
CREATE TABLE IF NOT EXISTS public.crm_intro_reads (
  user_id UUID NOT NULL REFERENCES public.users(id),
  conversation_id UUID NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('flag','lookback')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, conversation_id),
  FOREIGN KEY (user_id, conversation_id) REFERENCES public.crm_conversations(user_id, id)
);

-- Motion uses NextAuth, not Supabase JWTs. Deny browser Data API roles explicitly.
DO $$ DECLARE t TEXT; BEGIN
 FOREACH t IN ARRAY ARRAY['crm_person_links','crm_intro_reads'] LOOP
 EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',t);
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN EXECUTE format('REVOKE ALL ON public.%I FROM anon',t); END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN EXECUTE format('REVOKE ALL ON public.%I FROM authenticated',t); END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='crm_owner') THEN
 EXECUTE format('CREATE POLICY crm_owner ON public.%I USING (user_id::text=current_setting(%L,true)) WITH CHECK(user_id::text=current_setting(%L,true))',t,'motion.crm_user_id','motion.crm_user_id');
 END IF;
 END LOOP;
END $$;
