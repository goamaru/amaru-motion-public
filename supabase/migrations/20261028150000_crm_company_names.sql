-- Companies Motion named after a domain, each checked against its own website
-- for the name the site gives itself. Motion renames a company it makes after
-- this; for one made before, it only proposes the name, for the user to
-- confirm. outcome: NULL until checked; named (renamed); proposed; kept (the
-- user kept the domain in Tidy up); no_name (the site gave none, so the domain
-- stays); unreadable (tried again after a few days, while tries is under
-- three).
CREATE TABLE IF NOT EXISTS public.crm_company_names (
  user_id UUID NOT NULL REFERENCES public.users(id),
  company_id UUID NOT NULL,
  existed BOOLEAN NOT NULL DEFAULT false,
  outcome TEXT CHECK (outcome IN ('named','proposed','kept','no_name','unreadable')),
  proposed_name TEXT,
  tries INTEGER NOT NULL DEFAULT 0 CHECK (tries >= 0),
  checked_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, company_id),
  FOREIGN KEY (user_id, company_id) REFERENCES public.crm_companies(user_id, id)
);
-- Every company there now existed before this, including one named after a
-- domain only later, as when a website is set in Edit.
INSERT INTO public.crm_company_names (user_id, company_id, existed)
SELECT c.user_id, c.id, true FROM public.crm_companies c
ON CONFLICT DO NOTHING;

-- Motion uses NextAuth, not Supabase JWTs. Deny browser Data API roles explicitly.
DO $$ DECLARE t TEXT; BEGIN
 FOREACH t IN ARRAY ARRAY['crm_company_names'] LOOP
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
