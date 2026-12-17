-- People taken off a deal by hand. Email never puts them back on it, and their
-- own email stops coming to it, until they're added to the deal again.
CREATE TABLE IF NOT EXISTS public.crm_deal_removed_people (
  user_id UUID NOT NULL REFERENCES public.users(id),
  deal_id UUID NOT NULL,
  person_id UUID NOT NULL,
  removed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, deal_id, person_id),
  FOREIGN KEY (user_id, deal_id) REFERENCES public.crm_deals(user_id, id),
  FOREIGN KEY (user_id, person_id) REFERENCES public.crm_people(user_id, id)
);

-- Motion uses NextAuth, not Supabase JWTs. Deny browser Data API roles explicitly.
DO $$ DECLARE t TEXT; BEGIN
 FOREACH t IN ARRAY ARRAY['crm_deal_removed_people'] LOOP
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
