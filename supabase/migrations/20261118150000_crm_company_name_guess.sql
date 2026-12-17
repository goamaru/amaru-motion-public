-- A company whose website gave no name, or couldn't be opened in three tries,
-- is asked of the AI by its domain alone. ask_tried_at is when a question was
-- last put; asked_at is when one was answered, with a name or without, after
-- which the company isn't asked about again. A question that fails leaves
-- asked_at empty, and is put again days later.
ALTER TABLE public.crm_company_names
  ADD COLUMN IF NOT EXISTS asked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ask_tried_at TIMESTAMPTZ;
