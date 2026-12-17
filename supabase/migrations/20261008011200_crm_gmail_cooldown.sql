-- Keep pacing and Gmail retry deadlines across serverless invocations.
-- Metadata only; existing owner policies and Data API revocations still apply.
ALTER TABLE public.crm_sync_state
  ADD COLUMN IF NOT EXISTS gmail_next_request_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS gmail_retry_after TIMESTAMPTZ;
ALTER TABLE public.crm_test_runs
  ADD COLUMN IF NOT EXISTS retry_after TIMESTAMPTZ;
