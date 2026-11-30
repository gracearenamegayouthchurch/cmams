-- Distinguish regular Sunday attendance sheets from first-timer sheets.
ALTER TABLE sheet_uploads
  ADD COLUMN IF NOT EXISTS sheet_type text NOT NULL DEFAULT 'ATTENDANCE'
  CHECK (sheet_type IN ('ATTENDANCE', 'FIRST_TIMER'));
