// GPA / CGPA calculation — single source of truth, shared by marks.js,
// results.js and reports.js. Grade scale is read from the DB (grade_scales),
// never hard-coded, so the university can change bands without a deploy.
//
// GPA  = Σ(grade_point × credit_hours) / Σ(credit_hours)   (one exam/semester)
// CGPA = same formula over ALL published results for the student.
// Pass mark is grade_scale.is_passing (default: D/E and above pass, F fails).

function gradeForMarks(marks, totalMarks, gradeScale) {
  // Backward-compatible: gradeForMarks(marks, gradeScale) — old 2-arg call
  // treats the exam as out of 100.
  if (Array.isArray(totalMarks)) { gradeScale = totalMarks; totalMarks = 100; }
  const total = Number(totalMarks ?? 100);
  const obtained = Number(marks);
  if (!Number.isFinite(obtained) || !Number.isFinite(total) || total <= 0) return null;
  // Grade bands are percentages (A 90–100, B 80–89, …): convert the mark
  // to a percentage first, so an exam out of 50 or 200 grades the same as
  // one out of 100. Previously the raw mark was compared to the bands, so
  // 45/50 (90%) was graded F instead of A.
  const pct = Math.round(((obtained / total) * 100) * 10000) / 10000;
  if (pct < 0 || pct > 100) return null;
  const row = (gradeScale || []).find(
    (g) => pct >= Number(g.min_marks) && pct <= Number(g.max_marks),
  );
  return row || null;
}

function calculateGpa(rows) {
  // rows: [{grade_point, credit_hours}] — credit_hours defaults to 3.
  let points = 0;
  let credits = 0;
  for (const r of rows) {
    const ch = Number(r.credit_hours ?? 3);
    points += Number(r.grade_point) * ch;
    credits += ch;
  }
  if (credits === 0) return null;
  return Math.round((points / credits) * 1000) / 1000; // 3 decimals
}

async function getGradeScale(client) {
  const { rows } = await client.query(
    'SELECT grade, min_marks, max_marks, grade_point, is_passing FROM grade_scales ORDER BY min_marks DESC',
  );
  return rows;
}

// Compute (and return) a student's GPA for one exam and CGPA overall,
// from published results only — unless onlyPublished is false, in which
// case the exam's not-yet-published results count too. The published-only
// default is what students must ever see (CGPA, transcripts). The
// unpublished-inclusive form is only for the exam-GPA snapshot stored by
// results.calculate / the mark-correction approval: a freshly calculated
// result is unpublished by definition, so the published-only query
// returned no rows and the stored gpa was always null.
async function studentGpa(client, studentId, examId = null, onlyPublished = true) {
  const params = [studentId];
  let examFilter = '';
  if (examId) { params.push(examId); examFilter = 'AND r.exam_id = $2'; }
  const publishedFilter = onlyPublished ? 'AND r.is_published' : '';
  const { rows } = await client.query(
    `SELECT r.grade_point, s.credit_hours
       FROM results r JOIN subjects s ON s.id = r.subject_id
      WHERE r.student_id = $1 ${publishedFilter} ${examFilter}`,
    params,
  );
  return calculateGpa(rows);
}

module.exports = { gradeForMarks, calculateGpa, getGradeScale, studentGpa };
