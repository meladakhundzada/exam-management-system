// Class (lecture) attendance — the data behind the 75% rule.
//
// A student must have at least 75% attendance in EACH SUBJECT to sit
// that subject's exam (user rule, 2026-11-30; exactly 75% passes).
// This module records that attendance: one session per subject per day,
// one present/absent/late record per enrolled student per session.
//
// This is NOT the exam-day `attendance` table (one row per student per
// exam schedule, marked on exam day in routes/exams.js) — that table
// and its marking flow are untouched. Class attendance is counted over
// sessions held for the subject: total = sessions held, present =
// sessions where the student's record is 'present'. 'late' counts as
// NOT present (dashboard convention). A session with no record for a
// student counts as ABSENT for that student — the class was held and
// the student was not marked present. No sessions held yet = no data =
// the student is NOT blocked. The percentage/eligibility maths lives
// in utils/attendance.js (pure, unit-tested); this file only does SQL
// and scoping.
//
// Scoping: lecturers may only touch their own assigned subjects
// (getLecturerScope / lecturerOwnsSubject, as in routes/exams.js);
// super_admin / exam_officer may touch any subject; department heads
// read only subjects in their department. Students have no access.
const express = require('express');
const { body, param } = require('express-validator');
const { query } = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { logAudit } = require('../utils/audit');
const { getLecturerScope, lecturerOwnsSubject } = require('../utils/lecturerScope');
const { getDepartmentIdForUser } = require('../utils/scopes');
const { MIN_ATTENDANCE_PCT, attendancePct, isEligible } = require('../utils/attendance');

const router = express.Router();
router.use(authenticate);
const READERS = requireRole('super_admin', 'exam_officer', 'lecturer', 'department_head');
const MARKERS = requireRole('super_admin', 'exam_officer', 'lecturer');

// Load the subject row, or null. Lecturers see only their own subjects;
// department heads only subjects in their department.
async function loadSubject(subjectId) {
  const { rows } = await query('SELECT * FROM subjects WHERE id = $1', [subjectId]);
  return rows[0] || null;
}

async function assertSubjectAccess(req, res, subjectId) {
  const subject = await loadSubject(subjectId);
  if (!subject) {
    res.status(404).json({ success: false, error: 'Subject not found' });
    return null;
  }
  if (req.user.role === 'lecturer') {
    const scope = await getLecturerScope(req.user.id);
    if (!scope || !(await lecturerOwnsSubject(scope.lecturerId, subjectId))) {
      res.status(403).json({ success: false, error: 'Subject is not one of your assigned subjects' });
      return null;
    }
  }
  if (req.user.role === 'department_head') {
    const deptId = await getDepartmentIdForUser(req.user.id);
    if (deptId == null || subject.department_id !== deptId) {
      res.status(403).json({ success: false, error: 'Subject is not in your department' });
      return null;
    }
  }
  return subject;
}

// Per-student percentages for one subject, over ALL enrolled active
// students — including students with no records at all: their total is
// the number of sessions held and their present is 0, because a session
// with no record for a student counts as absent for that student.
async function percentagesForSubject(subjectId) {
  const { rows } = await query(
    `SELECT s.id AS student_id, s.student_id AS student_no, s.full_name,
            (SELECT count(*)::int FROM class_attendance_sessions WHERE subject_id = $1) AS total,
            count(*) FILTER (WHERE car.status = 'present')::int AS present
       FROM students s
       JOIN enrollments en ON en.student_id = s.id AND en.subject_id = $1 AND en.status = 'enrolled'
       LEFT JOIN class_attendance_sessions cas ON cas.subject_id = $1
       LEFT JOIN class_attendance_records car ON car.session_id = cas.id AND car.student_id = s.id
      WHERE s.status = 'active'
      GROUP BY s.id, s.student_id, s.full_name
      ORDER BY s.full_name`,
    [subjectId]);
  return rows.map((r) => ({
    student_id: r.student_id,
    student_no: r.student_no,
    full_name: r.full_name,
    present: r.present,
    total: r.total,
    percentage: attendancePct(r.present, r.total),
    eligible: isEligible(r.present, r.total, MIN_ATTENDANCE_PCT),
  }));
}

// ---- Sessions -------------------------------------------------------------
// GET /api/class-attendance/subjects/:subjectId/sessions — sessions held
// for a subject, newest first, with how many students were marked.
router.get('/subjects/:subjectId/sessions', READERS, param('subjectId').isInt(), validate,
  async (req, res, next) => {
    try {
      const subject = await assertSubjectAccess(req, res, req.params.subjectId);
      if (!subject) return;
      const { rows } = await query(
        `SELECT cas.*, t.full_name AS lecturer_name,
                (SELECT count(*)::int FROM class_attendance_records WHERE session_id = cas.id) AS marked_count
           FROM class_attendance_sessions cas
           LEFT JOIN lecturers t ON t.id = cas.lecturer_id
          WHERE cas.subject_id = $1 ORDER BY cas.session_date DESC, cas.id DESC`,
        [req.params.subjectId]);
      return res.json({ success: true, data: rows });
    } catch (err) { return next(err); }
  });

// POST /api/class-attendance/subjects/:subjectId/sessions — hold a class
// on a date. Body: { session_date: 'YYYY-MM-DD', lecturer_id? }.
// A lecturer's session is always recorded under their own lecturers row;
// staff may pass a lecturer_id (must exist) or leave it empty. One
// session per subject + date + lecturer (unique constraint → 409).
router.post('/subjects/:subjectId/sessions', MARKERS, param('subjectId').isInt(),
  [body('session_date').isISO8601(), body('lecturer_id').optional().isInt({ min: 1 })], validate,
  async (req, res, next) => {
    try {
      const subject = await assertSubjectAccess(req, res, req.params.subjectId);
      if (!subject) return;
      let lecturerId = req.body.lecturer_id || null;
      if (req.user.role === 'lecturer') {
        const scope = await getLecturerScope(req.user.id);
        if (!scope) return res.status(403).json({ success: false, error: 'No lecturer profile is linked to your account' });
        lecturerId = scope.lecturerId;
      } else if (lecturerId != null) {
        const lect = await query('SELECT id FROM lecturers WHERE id = $1', [lecturerId]);
        if (!lect.rows[0]) return res.status(404).json({ success: false, error: 'Lecturer not found' });
      }
      try {
        const { rows } = await query(
          `INSERT INTO class_attendance_sessions (subject_id, session_date, lecturer_id, created_by)
           VALUES ($1,$2,$3,$4) RETURNING *`,
          [req.params.subjectId, req.body.session_date, lecturerId, req.user.id]);
        await logAudit({ userId: req.user.id, action: 'class_attendance.session_create', entityType: 'class_attendance_sessions', entityId: rows[0].id, newValues: rows[0], req });
        return res.status(201).json({ success: true, data: rows[0] });
      } catch (err) {
        if (err.code === '23505') {
          return res.status(409).json({ success: false, error: 'A session already exists for this subject on that date' });
        }
        throw err;
      }
    } catch (err) { return next(err); }
  });

// ---- Enrolled students ----------------------------------------------------
// GET /api/class-attendance/subjects/:subjectId/students — active
// students enrolled in the subject (the marking roster).
router.get('/subjects/:subjectId/students', READERS, param('subjectId').isInt(), validate,
  async (req, res, next) => {
    try {
      const subject = await assertSubjectAccess(req, res, req.params.subjectId);
      if (!subject) return;
      const { rows } = await query(
        `SELECT s.id, s.student_id, s.full_name, s.email
           FROM students s
           JOIN enrollments en ON en.student_id = s.id AND en.subject_id = $1 AND en.status = 'enrolled'
          WHERE s.status = 'active' ORDER BY s.full_name`,
        [req.params.subjectId]);
      return res.json({ success: true, data: rows });
    } catch (err) { return next(err); }
  });

// ---- Percentages ----------------------------------------------------------
// GET /api/class-attendance/subjects/:subjectId/percentages — one row per
// enrolled active student: present / total sessions, percentage (null
// when no sessions held yet) and eligible (true when no sessions yet,
// or at least 75% — exactly 75% passes).
router.get('/subjects/:subjectId/percentages', READERS, param('subjectId').isInt(), validate,
  async (req, res, next) => {
    try {
      const subject = await assertSubjectAccess(req, res, req.params.subjectId);
      if (!subject) return;
      return res.json({ success: true, data: await percentagesForSubject(req.params.subjectId) });
    } catch (err) { return next(err); }
  });

// ---- Session records ------------------------------------------------------
// GET /api/class-attendance/sessions/:sessionId/records — the session
// plus every enrolled active student with their status for it (null
// when not marked yet — an unmarked student counts as absent, see the
// header comment, but the UI shows them as unmarked until saved).
router.get('/sessions/:sessionId/records', READERS, param('sessionId').isInt(), validate,
  async (req, res, next) => {
    try {
      const { rows: sessRows } = await query(
        `SELECT cas.*, sub.code AS subject_code, sub.title AS subject_title
           FROM class_attendance_sessions cas
           JOIN subjects sub ON sub.id = cas.subject_id WHERE cas.id = $1`,
        [req.params.sessionId]);
      if (!sessRows[0]) return res.status(404).json({ success: false, error: 'Session not found' });
      const subject = await assertSubjectAccess(req, res, sessRows[0].subject_id);
      if (!subject) return;
      const { rows } = await query(
        `SELECT s.id AS student_id, s.student_id AS student_no, s.full_name, car.status
           FROM students s
           JOIN enrollments en ON en.student_id = s.id AND en.subject_id = $1 AND en.status = 'enrolled'
           LEFT JOIN class_attendance_records car ON car.session_id = $2 AND car.student_id = s.id
          WHERE s.status = 'active' ORDER BY s.full_name`,
        [sessRows[0].subject_id, req.params.sessionId]);
      return res.json({ success: true, data: { session: sessRows[0], records: rows } });
    } catch (err) { return next(err); }
  });

// POST /api/class-attendance/sessions/:sessionId/records — bulk upsert.
// Body: { records: [{ student_id, status: present|absent|late }] }.
// Only students enrolled in the session's subject may be marked;
// anyone else is rejected (400) and nothing is saved.
router.post('/sessions/:sessionId/records', MARKERS, param('sessionId').isInt(),
  [body('records').isArray({ min: 1 }),
   body('records.*.student_id').isInt({ min: 1 }),
   body('records.*.status').isIn(['present', 'absent', 'late'])], validate,
  async (req, res, next) => {
    try {
      const { rows: sessRows } = await query(
        'SELECT * FROM class_attendance_sessions WHERE id = $1', [req.params.sessionId]);
      if (!sessRows[0]) return res.status(404).json({ success: false, error: 'Session not found' });
      const subject = await assertSubjectAccess(req, res, sessRows[0].subject_id);
      if (!subject) return;
      const ids = [...new Set(req.body.records.map((r) => r.student_id))];
      const enrolled = await query(
        `SELECT student_id FROM enrollments WHERE subject_id = $1 AND status = 'enrolled'
          AND student_id = ANY($2::int[])`,
        [sessRows[0].subject_id, ids]);
      const enrolledSet = new Set(enrolled.rows.map((r) => r.student_id));
      const notEnrolled = ids.filter((id) => !enrolledSet.has(id));
      if (notEnrolled.length) {
        return res.status(400).json({
          success: false,
          error: `Student(s) ${notEnrolled.join(', ')} are not enrolled in this subject`,
        });
      }
      const values = [];
      for (const r of req.body.records) {
        const { rows } = await query(
          `INSERT INTO class_attendance_records (session_id, student_id, status, marked_by)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (session_id, student_id)
           DO UPDATE SET status = EXCLUDED.status, marked_by = EXCLUDED.marked_by, marked_at = now()
           RETURNING *`,
          [req.params.sessionId, r.student_id, r.status, req.user.id]);
        values.push(rows[0]);
      }
      await logAudit({ userId: req.user.id, action: 'class_attendance.record', entityType: 'class_attendance_records', entityId: Number(req.params.sessionId), newValues: { count: values.length }, req });
      return res.json({ success: true, data: values });
    } catch (err) { return next(err); }
  });

module.exports = router;
