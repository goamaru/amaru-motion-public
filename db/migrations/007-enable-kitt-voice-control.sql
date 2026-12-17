UPDATE settings
   SET value = 'true',
       updated_at = NOW()
 WHERE key = 'assistant_voice_control_enabled'
   AND value = 'false';
