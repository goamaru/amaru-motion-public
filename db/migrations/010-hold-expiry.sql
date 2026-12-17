-- Holds now expire when their LAST offered slot has passed (hold-manager.ts),
-- not 48 hours after creation — the old rule closed the reply window before a
-- 3-7-business-day meeting ever arrived. Recompute existing pending rows so
-- the first sweeper run (api/cron/holds-expiry) judges them by the new rule.
UPDATE holds
SET expires_at = sub.last_end
FROM (
  SELECT h.id,
         MAX(GREATEST(
           (t->>'end')::timestamptz,
           COALESCE(NULLIF(t->>'protected_end','')::timestamptz, (t->>'end')::timestamptz)
         )) AS last_end
  FROM holds h
  CROSS JOIN LATERAL jsonb_array_elements(h.proposed_times) AS t
  WHERE h.status = 'pending'
  GROUP BY h.id
) sub
WHERE holds.id = sub.id;
