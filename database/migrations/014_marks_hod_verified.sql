-- ============================================================================
-- 014_marks_hod_verified.sql — Department Head verification step for marks.
-- ============================================================================
-- The marks flow gains a formal sequential step (user's decision,
-- 2026-11-30): draft → submitted → hod_verified → approved → calculate
-- → publish. The Department Head verifies submitted marks before an
-- Exam Officer / Examination Controller may approve them.
--
-- This migration adds the 'hod_verified' value to the marks.status CHECK
-- constraint created by 001_init.sql. Postgres auto-names an inline
-- CHECK constraint <table>_<column>_check, so the constraint is
-- marks_status_check; DROP ... IF EXISTS + ADD CONSTRAINT makes
-- re-running this file a no-op. Do NOT run 002_seed.sql.
-- ============================================================================

ALTER TABLE marks DROP CONSTRAINT IF EXISTS marks_status_check;
ALTER TABLE marks ADD CONSTRAINT marks_status_check
  CHECK (status IN ('draft', 'submitted', 'hod_verified', 'approved', 'rejected'));
