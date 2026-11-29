-- 009_priority_and_tasks.sql — two things the paper diary still carried.
-- 1) A manager can mark a contact as priority so every recruiter on the sheet calls it first.
--    Priority belongs to the contact (sheet_row), not to one recruiter's copy, because it is an
--    instruction about the lead itself.
-- 2) Tasks: a short to-do list a manager or the HR Admin hands to a person, who closes it themselves.

ALTER TABLE sheet_row ADD COLUMN IF NOT EXISTS priority boolean NOT NULL DEFAULT false;
ALTER TABLE sheet_row ADD COLUMN IF NOT EXISTS priority_by uuid REFERENCES staff(id) ON DELETE SET NULL;
ALTER TABLE sheet_row ADD COLUMN IF NOT EXISTS priority_at timestamptz;

COMMENT ON COLUMN sheet_row.priority IS 'Flagged by a manager or the HR Admin: call before the rest of the sheet.';
COMMENT ON COLUMN sheet_row.priority_at IS 'When the flag was last switched on; null while the contact is not priority.';

CREATE TABLE task (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title       text NOT NULL CHECK (btrim(title) <> ''),
  details     text NOT NULL DEFAULT '',
  assigned_to uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  assigned_by uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  due_date    date,
  priority    boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  done_at     timestamptz,
  done_note   text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  -- Closing is a fact with a timestamp, so it cannot be recorded without one.
  CHECK (status <> 'done' OR done_at IS NOT NULL)
);

CREATE INDEX task_assignee_idx ON task (assigned_to, status, due_date DESC);
CREATE INDEX task_assigner_idx ON task (assigned_by, status);

CREATE TRIGGER task_touch BEFORE UPDATE ON task
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
