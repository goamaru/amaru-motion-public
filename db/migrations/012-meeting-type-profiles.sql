-- Meeting types map an AI-selected meeting intent to the correct duration,
-- format, and external calendar link. The value is a validated JSON array;
-- an empty value lets the app supply the four safe starter profiles.
INSERT INTO settings (key, value, label, category, is_secret)
VALUES ('meeting_type_profiles', '', 'Meeting Types', 'booking', FALSE)
ON CONFLICT (key) DO NOTHING;
