// Supplementary (resit) mark cap — user's decision, 2026-11-30.
// A supplementary pass is capped at the minimum pass mark: 50% of the
// exam total, i.e. grade E. A student who scores 80/100 on a supplementary
// exam gets 50 recorded (grade E), not 80. A failing resit score stays
// as scored (40/100 stays 40, still F). The original attempt's mark is
// never touched — the cap applies only to marks of a supplementary exam
// (examinations.exam_type = 'supplementary').
const RESIT_PASS_CAP_PCT = 50;

function isSupplementaryExamType(examType) {
  return examType === 'supplementary';
}

// Cap an obtained mark for a supplementary exam at 50% of the total.
// Regular exams pass through untouched. Rounded to 2 decimals so the
// result fits NUMERIC(5,2) cleanly (e.g. total 75 -> cap 37.5).
function capObtainedMarks(obtained, total, isSupplementary) {
  const value = Number(obtained);
  const max = Number(total);
  if (!isSupplementary || !Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return value;
  const cap = Math.round(((max * RESIT_PASS_CAP_PCT) / 100) * 100) / 100;
  return Math.min(value, cap);
}

module.exports = { RESIT_PASS_CAP_PCT, isSupplementaryExamType, capObtainedMarks };
