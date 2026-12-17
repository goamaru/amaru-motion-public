-- A deal can be with a person instead of a company: Add to pipeline and Add
-- deal can leave Company empty, and the people on the deal are who it's with.
-- The app makes sure each new deal has a company or at least one person.
ALTER TABLE public.crm_deals ALTER COLUMN company_id DROP NOT NULL;
