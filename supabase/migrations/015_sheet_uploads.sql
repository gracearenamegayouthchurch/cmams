-- Sheet uploads log (kept separate from attendance_records) and configurable retention rules.
CREATE TABLE IF NOT EXISTS sheet_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_date date NOT NULL,
  filename text NOT NULL,
  uploaded_by_staff_id uuid REFERENCES staff_users(id) ON DELETE SET NULL,
  total_rows int NOT NULL DEFAULT 0,
  matched_count int NOT NULL DEFAULT 0,
  added_count int NOT NULL DEFAULT 0,
  skipped_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sheet_upload_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  upload_id uuid NOT NULL REFERENCES sheet_uploads(id) ON DELETE CASCADE,
  person_id uuid REFERENCES people(id) ON DELETE SET NULL,
  raw_name text NOT NULL,
  normalized_name text NOT NULL,
  phone_e164 text,
  compound_name text,
  room text,
  department_name text,
  academic_level text,
  match_status text NOT NULL CHECK (match_status IN ('MATCHED_EXISTING', 'ADDED_NEW', 'SUGGESTED_NEW', 'SKIPPED_NO_PHONE')),
  warning text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sheet_upload_entries_upload_id ON sheet_upload_entries(upload_id);
CREATE INDEX IF NOT EXISTS idx_sheet_upload_entries_person_id ON sheet_upload_entries(person_id);
CREATE INDEX IF NOT EXISTS idx_sheet_upload_entries_phone ON sheet_upload_entries(phone_e164);

CREATE TABLE IF NOT EXISTS sheet_retention_rules (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  min_appearances int NOT NULL DEFAULT 2 CHECK (min_appearances >= 1 AND min_appearances <= 52),
  window_days int CHECK (window_days IS NULL OR (window_days >= 1 AND window_days <= 365)),
  updated_by_staff_id uuid REFERENCES staff_users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO sheet_retention_rules (id, min_appearances, window_days)
VALUES (1, 2, NULL)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE sheet_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE sheet_upload_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE sheet_retention_rules ENABLE ROW LEVEL SECURITY;
