// Class-attendance eligibility — pure helpers, no database access.
// Used by both the class-attendance API (routes/attendance.js) and the
// exam-registration check (routes/exams.js), so the 75% rule is decided
// in exactly one place.
//
// The rule (user rule, 2026-11-30): a student must have at least 75%
// attendance in EACH SUBJECT to sit that subject's exam. Exactly 75%
// passes. 'late' counts as NOT present (matches the dashboard
// attendance-rate convention). A session with no record for a student
// counts as ABSENT for that student — the class was held and the
// student was not marked present — so `total` is the number of sessions
// held for the subject and `present` is the number of those sessions
// where the student's record is 'present'. No sessions held yet means
// there is nothing to fail: the student is NOT blocked.
//
// All comparisons are integer-exact (present*100 vs threshold*total)
// so float rounding can never fail a student on the boundary.
const MIN_ATTENDANCE_PCT = 75;

// Attendance percentage as a number rounded to one decimal, or null
// when there is no data yet (total <= 0) — "No sessions yet", not 0%.
function attendancePct(present, total) {
  const p = Number(present);
  const t = Number(total);
  if (!Number.isFinite(p) || !Number.isFinite(t) || t <= 0) return null;
  if (p < 0) return null;
  return Math.round((p / t) * 1000) / 10;
}

// True when the student may sit the exam in the subject: no sessions
// held yet (no data) is eligible, exactly the threshold passes, and
// anything below the threshold fails.
function isEligible(present, total, threshold = MIN_ATTENDANCE_PCT) {
  const p = Number(present);
  const t = Number(total);
  const th = Number(threshold);
  if (!Number.isFinite(p) || !Number.isFinite(t) || !Number.isFinite(th)) return true;
  if (t <= 0) return true; // no sessions held yet — not blocked
  if (p <= 0) return false;
  return p * 100 >= th * t;
}

module.exports = { MIN_ATTENDANCE_PCT, attendancePct, isEligible };
