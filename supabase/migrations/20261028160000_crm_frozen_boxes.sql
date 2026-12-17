-- The empty boxes that Save in Edit made the user's before it locked only
-- what changed (October 27), as they are when this ships: on people, Title,
-- Company, Relationship, Category, Priority and Notes; on companies, Website,
-- What they do, Category, Priority and Notes; on deals, Company, Value (not an
-- ongoing deal's, which the switch to Ongoing cleared on purpose), Next step
-- and Notes. Settings → Tidy up offers to open these, once: never a box
-- emptied on purpose after this, nor one the user kept as it is there. Noted
-- only when the table is made, so running this again changes nothing.
DO $$ BEGIN
IF to_regclass('public.crm_frozen_boxes') IS NULL THEN
  CREATE TABLE public.crm_frozen_boxes (
    user_id UUID NOT NULL REFERENCES public.users(id),
    kind TEXT NOT NULL CHECK (kind IN ('people','companies','deals')),
    record_id UUID NOT NULL,
    boxes TEXT[] NOT NULL,
    PRIMARY KEY (user_id, kind, record_id)
  );
  INSERT INTO public.crm_frozen_boxes (user_id, kind, record_id, boxes)
  SELECT user_id, kind, id, boxes FROM (
    SELECT r.user_id, 'people' AS kind, r.id, ARRAY(SELECT k FROM unnest(ARRAY['title','company_id','relationship','category','priority','notes']) AS k WHERE k = ANY(r.locked_fields) AND NULLIF(btrim(to_jsonb(r)->>k), '') IS NULL) AS boxes FROM public.crm_people r
    UNION ALL
    SELECT r.user_id, 'companies', r.id, ARRAY(SELECT k FROM unnest(ARRAY['website','description','category','priority','notes']) AS k WHERE k = ANY(r.locked_fields) AND NULLIF(btrim(to_jsonb(r)->>k), '') IS NULL) FROM public.crm_companies r
    UNION ALL
    SELECT r.user_id, 'deals', r.id, ARRAY(SELECT k FROM unnest(ARRAY['company_id','value_cents','next_step','notes']) AS k WHERE k = ANY(r.locked_fields) AND NULLIF(btrim(to_jsonb(r)->>k), '') IS NULL AND NOT (k = 'value_cents' AND r.pricing = 'ongoing')) FROM public.crm_deals r
  ) frozen WHERE cardinality(boxes) > 0;
END IF;
END $$;

-- People whose name only stands in for their address, kept as it is in Tidy
-- up: their name isn't offered again.
CREATE TABLE IF NOT EXISTS public.crm_kept_names (
  user_id UUID NOT NULL REFERENCES public.users(id),
  person_id UUID NOT NULL,
  PRIMARY KEY (user_id, person_id),
  FOREIGN KEY (user_id, person_id) REFERENCES public.crm_people(user_id, id)
);

-- Motion uses NextAuth, not Supabase JWTs. Deny browser Data API roles explicitly.
DO $$ DECLARE t TEXT; BEGIN
 FOREACH t IN ARRAY ARRAY['crm_frozen_boxes','crm_kept_names'] LOOP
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
