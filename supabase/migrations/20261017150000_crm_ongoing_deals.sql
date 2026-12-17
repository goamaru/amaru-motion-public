-- Ongoing partnership deals. An ongoing deal has no fixed value: it keeps its own
-- rates and a hand-entered list of work still to bill, and shows invoices that
-- Motion reads from Wave (Motion never writes to Wave). Existing deals stay "fixed".
ALTER TABLE public.crm_deals ADD COLUMN IF NOT EXISTS pricing TEXT NOT NULL DEFAULT 'fixed' CHECK (pricing IN ('fixed','ongoing'));

CREATE TABLE IF NOT EXISTS public.crm_deal_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id),
  deal_id UUID NOT NULL,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
  unit TEXT NOT NULL CHECK (unit IN ('hour','session','client','flat')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, id),
  FOREIGN KEY (user_id, deal_id) REFERENCES public.crm_deals(user_id, id)
);

-- The primary key is the rule that a Wave customer belongs to one deal at most.
CREATE TABLE IF NOT EXISTS public.crm_deal_wave_customers (
  user_id UUID NOT NULL REFERENCES public.users(id),
  deal_id UUID NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  last_poll_at TIMESTAMPTZ, last_full_at TIMESTAMPTZ, last_good_at TIMESTAMPTZ,
  last_error TEXT CHECK (last_error IN ('rejected','unavailable','not_found')),
  last_error_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, customer_id),
  FOREIGN KEY (user_id, deal_id) REFERENCES public.crm_deals(user_id, id)
);

-- Whole cents. An overpaid invoice owes less than nothing, so due_cents may be negative.
CREATE TABLE IF NOT EXISTS public.crm_deal_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id),
  deal_id UUID NOT NULL,
  wave_invoice_id TEXT NOT NULL,
  wave_customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  invoice_number TEXT NOT NULL,
  invoice_date DATE NOT NULL,
  due_date DATE,
  status TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  total_cents BIGINT NOT NULL,
  paid_cents BIGINT NOT NULL,
  due_cents BIGINT NOT NULL,
  view_url TEXT,
  lines JSONB NOT NULL DEFAULT '[]',
  left_out BOOLEAN NOT NULL DEFAULT false,
  wave_modified_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, id),
  UNIQUE (user_id, wave_invoice_id),
  FOREIGN KEY (user_id, deal_id) REFERENCES public.crm_deals(user_id, id)
);

CREATE TABLE IF NOT EXISTS public.crm_deal_work (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id),
  deal_id UUID NOT NULL,
  worked_on DATE NOT NULL,
  description TEXT NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 500),
  amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  rate_name TEXT,
  quantity NUMERIC(10,2),
  invoice_id UUID,
  copied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, id),
  FOREIGN KEY (user_id, deal_id) REFERENCES public.crm_deals(user_id, id),
  FOREIGN KEY (user_id, invoice_id) REFERENCES public.crm_deal_invoices(user_id, id)
);

CREATE INDEX IF NOT EXISTS crm_deal_invoices_by_date ON public.crm_deal_invoices(user_id, deal_id, invoice_date);
CREATE INDEX IF NOT EXISTS crm_deal_work_by_date ON public.crm_deal_work(user_id, deal_id, worked_on);

-- Motion uses NextAuth, not Supabase JWTs. Deny browser Data API roles explicitly.
DO $$ DECLARE t TEXT; BEGIN
 FOREACH t IN ARRAY ARRAY['crm_deal_rates','crm_deal_wave_customers','crm_deal_invoices','crm_deal_work'] LOOP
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
