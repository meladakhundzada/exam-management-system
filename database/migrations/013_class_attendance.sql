-- ============================================================================
-- 013_class_attendance.sql — class (lecture) attendance, per subject.
-- ============================================================================
-- The 75% rule (user rule, 2026-11-30) needs REAL class attendance: a
-- student must have at least 75% attendance in EACH SUBJECT to sit that
-- subject's exam. The only attendance the system had before this was
-- EXAM-DAY attendance (the `attendance` table: one row per student per
-- exam schedule), which cannot measure class attendance — at normal
-- registration time no exam-day rows exist yet, so the rule could never
-- block anyone. These two tables are the class-attendance record; the
-- exam-day `attendance` table and its marking flow are NOT touched.
--
-- Rule, stated plainly (also in backend/src/utils/attendance.js):
--   total   = number of sessions held for the subject
--   present = sessions where the student's record is 'present'
--   ('late' counts as NOT present, matching the dashboard attendance
--   rate convention). A session with no record for a student counts as
--   ABSENT for that student — the lecturer held the class and the
--   student was not marked present. No sessions held yet = no data =
--   the student is NOT blocked from registration.
--
-- Idempotent: CREATE TABLE IF NOT EXISTS / CREATE UNIQUE INDEX IF NOT
-- EXISTS, so re-running this file is a no-op. Do NOT run 002_seed.sql.
-- ============================================================================

CREATE TABLE IF NOT EXISTS class_attendance_sessions (
  id           SERIAL PRIMARY KEY,
  subject_id   INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  session_date DATE NOT NULL,
  lecturer_id  INTEGER REFERENCES lecturers(id) ON DELETE SET NULL,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT class_attendance_sessions_unique
    UNIQUE (subject_id, session_date, lecturer_id)
);

CREATE TABLE IF NOT EXISTS class_attendance_records (
  id         SERIAL PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES class_attendance_sessions(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  status     VARCHAR(10) NOT NULL CHECK (status IN ('present', 'absent', 'late')),
  marked_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  marked_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT class_attendance_records_unique
    UNIQUE (session_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_class_attendance_sessions_subject
  ON class_attendance_sessions(subject_id, session_date);
CREATE INDEX IF NOT EXISTS idx_class_attendance_records_session
  ON class_attendance_records(session_id);
CREATE INDEX IF NOT EXISTS idx_class_attendance_records_student
  ON class_attendance_records(student_id);
