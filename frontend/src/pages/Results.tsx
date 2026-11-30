import { useEffect, useState } from 'react';
import {
  resultsApi, examsApi, studentsApi, subjectsApi, ResultRow, Exam,
  normalizeResultRow, normalizeExam, gpaFromRows,
  apiErrorMessage, downloadBlob,
} from '../services/api';
import { useAuth } from '../context/AuthContext';

const GRADE_BADGE: Record<string, string> = {
  A: 'bg-emerald-100 text-emerald-700', B: 'bg-blue-100 text-blue-700',
  C: 'bg-amber-100 text-amber-700', D: 'bg-orange-100 text-orange-700',
  F: 'bg-red-100 text-red-700',
};

export default function Results() {
  const { user, hasRole } = useAuth();
  const isStudent = hasRole('STUDENT');
  const isStaff = hasRole('SUPER_ADMIN', 'EXAM_OFFICER', 'EXAM_CONTROLLER');
  // Lecturers look results up per student (GET /api/results/student/:id
  // allows any authenticated role except a student viewing someone else),
  // but only their own subjects are shown: the backend list endpoint has
  // no lecturer scoping, so filter the returned rows client-side.
  const isLecturer = hasRole('LECTURER');
  const [mySubjectCodes, setMySubjectCodes] = useState<Set<string> | null>(null);
  // Students see only their own results; staff enter a student number
  // (001) or an internal id to inspect.
  const [studentInput, setStudentInput] = useState(user?.studentId ?? '');
  // Internal students.id resolved from the input — what the API needs.
  const [studentId, setStudentId] = useState(user?.studentId ?? '');
  const [results, setResults] = useState<ResultRow[]>([]);
  const [gpa, setGpa] = useState<number | null>(null);
  const [cgpa, setCgpa] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exams, setExams] = useState<Exam[]>([]);
  const [selectedExamId, setSelectedExamId] = useState('');
  const [working, setWorking] = useState(false);
  // Marks skipped by the last calculation (approved but no grade band
  // covers their percentage) — the API reports them instead of dropping
  // them silently, so staff can fix the grade scale or the mark.
  const [skipped, setSkipped] = useState<Array<{
    student_name: string; subject_code: string; obtained_marks: number;
    total_marks: number; percentage: number | null; reason: string;
  }>>([]);
  // Failed students for the selected exam (staff only): published results
  // with grade F — the supplementary / resit candidates. The Results page
  // used to be per-student only, so staff had no way to see who failed a
  // subject and pick them for a supplementary exam. F is the only failing
  // grade in the grade scale (E at 50% and above passes), so grade F is
  // exactly "below the pass mark". Only published results count: an
  // unpublished F is not a final failure yet. Paged through: the API caps
  // limit at 100, and a whole exam can have more rows than that.
  const [failedRows, setFailedRows] = useState<ResultRow[]>([]);
  const [failedLoading, setFailedLoading] = useState(false);
  const [failedError, setFailedError] = useState<string | null>(null);
  const [failedTick, setFailedTick] = useState(0);

  useEffect(() => {
    if (!isStaff || !selectedExamId) { setFailedRows([]); setFailedError(null); return; }
    let cancelled = false;
    setFailedLoading(true);
    (async () => {
      try {
        const all: ResultRow[] = [];
        let page = 1;
        let totalPages = 1;
        do {
          const { data } = await resultsApi.list({ exam_id: selectedExamId, limit: 100, page });
          const rows = (data.data as unknown as Record<string, unknown>[]).map(normalizeResultRow);
          all.push(...rows);
          totalPages = data.pagination?.totalPages ?? data.meta?.totalPages ?? 1;
          page += 1;
        } while (page <= totalPages && !cancelled);
        if (cancelled) return;
        setFailedRows(all.filter((r) => r.status === 'PUBLISHED' && r.grade === 'F'));
        setFailedError(null);
      } catch (err) {
        if (!cancelled) { setFailedError(apiErrorMessage(err)); setFailedRows([]); }
      } finally {
        if (!cancelled) setFailedLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedExamId, isStaff, failedTick]);

  // Failed rows grouped by subject, in the order the subjects first appear.
  const failedGroups: Array<{ subjectCode: string; subjectName: string; students: ResultRow[] }> = [];
  for (const r of failedRows) {
    const g = failedGroups.find((x) => x.subjectCode === r.subjectCode);
    if (g) g.students.push(r);
    else failedGroups.push({ subjectCode: r.subjectCode, subjectName: r.subjectName, students: [r] });
  }

  useEffect(() => {
    if (isStaff) {
      examsApi.list({ limit: 200 }).then(
        ({ data }) => setExams(
          (data.data as unknown as Record<string, unknown>[]).map(normalizeExam),
        ),
        () => undefined,
      );
    }
    if (isLecturer && user?.lecturerId) {
      subjectsApi.list({ lecturer_id: Number(user.lecturerId), limit: 500 }).then(
        ({ data }) => setMySubjectCodes(new Set(
          (data.data as unknown as Array<{ code: string }>).map((s) => String(s.code)),
        )),
        () => setMySubjectCodes(new Set()),
      );
    } else if (isLecturer) {
      // Lecturer with no linked profile: fail closed with an empty scope
      // instead of leaving mySubjectCodes null (which used to show every
      // student's results unfiltered until the fetch finished).
      setMySubjectCodes(new Set());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStaff, isLecturer, user?.lecturerId]);

  // Resolve what the user typed to the internal students.id:
  // - the public student number (e.g. 001) is looked up via the students
  //   search, matching student_id exactly;
  // - otherwise a bare number is the internal record id, but only when
  //   that record actually exists AND is the student typed: GET returns
  //   the record for the numeric id, so a leading-zero code such as 001
  //   must match that record's student number, and a plain id such as 1
  //   must match its internal id — otherwise the wrong student's results
  //   would load. The old fallback (first search hit, or any bare number
  //   passed straight through) silently loaded a different student when
  //   the input was a partial code, a name, or a mistyped number.
  const resolveStudentId = async (input: string): Promise<string> => {
    const trimmed = input.trim();
    const { data } = await studentsApi.list({ search: trimmed, limit: 10 });
    const rows = data.data as unknown as Array<Record<string, unknown>>;
    const byCode = rows.find(
      (r) => String(r.student_id ?? '').toLowerCase() === trimmed.toLowerCase(),
    );
    if (byCode) return String(byCode.id);
    if (/^\d+$/.test(trimmed)) {
      try {
        const { data: got } = await studentsApi.get(trimmed);
        const rec = got.data as unknown as Record<string, unknown>;
        const code = String(rec.student_id ?? (rec as { studentNo?: unknown }).studentNo ?? '');
        if (code === trimmed || String(rec.id) === String(Number(trimmed))) return String(rec.id);
      } catch {
        // Fall through to the "not found" error below.
      }
    }
    throw new Error(`No student found for "${trimmed}". Use the student number (e.g. 001).`);
  };

  const load = async (id: string) => {
    if (!id.trim()) { setError('Enter a student ID to view results.'); return; }
    setLoading(true);
    try {
      // A student viewing their own results already has their internal
      // id (user.studentId, from /auth/me) — skip the lookup entirely:
      // GET /api/students is forbidden for the student role, so resolving
      // it through the list used to 403 and the student saw no results.
      const internalId = (isStudent && user?.studentId && id.trim() === user.studentId)
        ? id.trim()
        : await resolveStudentId(id);
      const { data } = await resultsApi.byStudent(internalId);
      // Only adopt the id once the lookup succeeded: the old code set it
      // before the call, so a failed lookup left a stale id behind and
      // the Admit Card button could download another student's card.
      setStudentId(internalId);
      const rows = (data.data.results as unknown as Record<string, unknown>[]).map(normalizeResultRow);
      setResults(rows);
      // The response has no gpa field — only cgpa. GPA for the rows shown
      // is computed from them (credit-weighted grade points).
      setGpa(gpaFromRows(rows));
      setCgpa(data.data.cgpa == null ? null : Number(data.data.cgpa));
      setSkipped([]);
      setError(null);
    } catch (err) {
      setError(apiErrorMessage(err));
      setStudentId('');
      setResults([]);
      setGpa(null);
      setCgpa(null);
    } finally {
      setLoading(false);
    }
  };

  // Students auto-load their own published results on mount.
  useEffect(() => {
    if (isStudent && user?.studentId) load(user.studentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStudent, user?.studentId]);

  const downloadTranscript = async () => {
    if (!studentId) { setError('Load a student first.'); return; }
    try {
      const res = await resultsApi.transcript(studentId);
      downloadBlob(res.data, `transcript-${studentId}.pdf`);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  };

  const downloadAdmitCard = async () => {
    if (!studentId) { setError('Load a student first.'); return; }
    if (!selectedExamId) { setError('Choose an exam for the admit card.'); return; }
    try {
      const res = await resultsApi.admitCard(studentId, selectedExamId);
      downloadBlob(res.data, `admit-card-${studentId}.pdf`);
      setNotice('Admit card downloaded.');
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  };

  const calculateResults = async () => {
    if (!selectedExamId) { setError('Choose an exam to calculate results for.'); return; }
    setWorking(true);
    try {
      const { data } = await resultsApi.calculate(selectedExamId);
      const skippedRows = (data as unknown as {
        skipped?: Array<{
          student_name: string; subject_code: string; obtained_marks: number;
          total_marks: number; percentage: number | null; reason: string;
        }>;
      }).skipped ?? [];
      setSkipped(skippedRows);
      setNotice(data.message ?? `${(data.data as unknown[]).length} result(s) calculated from approved marks.`);
      setError(null);
      setFailedTick((t) => t + 1);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setWorking(false);
    }
  };

  const publishResults = async () => {
    if (!selectedExamId) { setError('Choose an exam to publish results for.'); return; }
    setWorking(true);
    try {
      const { data } = await resultsApi.publish(selectedExamId);
      setNotice(data.message ?? 'Results published.');
      setError(null);
      setFailedTick((t) => t + 1);
      if (studentId) await load(studentId);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setWorking(false);
    }
  };

  // Unpublish: the API exists (resultsApi.unpublish) and the correction
  // flow requires it — approving a correction for a published mark is
  // blocked until the exam is unpublished — but no page exposed it, so
  // an officer had no way to withdraw published results from the UI.
  const unpublishResults = async () => {
    if (!selectedExamId) { setError('Choose an exam to unpublish results for.'); return; }
    setWorking(true);
    try {
      const { data } = await resultsApi.unpublish(selectedExamId);
      setNotice((data as unknown as { message?: string }).message ?? 'Results unpublished.');
      setError(null);
      setFailedTick((t) => t + 1);
      if (studentId) await load(studentId);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setWorking(false);
    }
  };

  // Lecturers see only rows for their own subjects. While their subject
  // list is still loading (mySubjectCodes null) show nothing — the old
  // code fell through to the unfiltered list and briefly showed every
  // student's results for other lecturers' subjects. The CGPA shown is
  // the one the API returns, which for a lecturer is computed over
  // their own subjects only (backend /results/student/:id).
  const scopeLoading = isLecturer && mySubjectCodes === null;
  const visibleResults = scopeLoading
    ? []
    : isLecturer && mySubjectCodes
      ? results.filter((r) => mySubjectCodes.has(r.subjectCode))
      : results;
  const visibleGpa = isLecturer ? gpaFromRows(visibleResults) : gpa;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Results</h1>
        <p className="text-sm text-slate-500">
          Only published results are visible here. Unpublished results are never returned by the API to students.
          {isLecturer ? ' Lecturers see results for their own subjects only.' : ''}
        </p>
      </div>

      {!isStudent && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm font-medium">Student ID
            <input value={studentInput} onChange={(e) => setStudentInput(e.target.value)} placeholder="e.g. 001" className="mt-1 block w-64 rounded-lg border px-3 py-2" />
          </label>
          <button onClick={() => load(studentInput)} disabled={loading} className="rounded-lg bg-navy-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {loading ? 'Loading…' : 'View results'}
          </button>
          <button onClick={downloadTranscript} disabled={!studentId || results.length === 0} className="rounded-lg border bg-white px-4 py-2 text-sm dark:bg-slate-800 disabled:opacity-50">
            Download transcript (PDF)
          </button>
        </div>
      )}

      {isStaff && (
        <div className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
          <label className="text-sm font-medium">Exam
            <select value={selectedExamId} onChange={(e) => setSelectedExamId(e.target.value)} className="mt-1 block w-72 rounded-lg border bg-white px-3 py-2 dark:bg-slate-800">
              <option value="">— Select an exam —</option>
              {exams.map((e) => (
                <option key={e.id} value={e.id}>{e.title} · {e.examType} · {e.startDate}</option>
              ))}
            </select>
          </label>
          <button onClick={calculateResults} disabled={working || !selectedExamId} className="rounded-lg bg-navy-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {working ? 'Working…' : 'Calculate results'}
          </button>
          <button onClick={publishResults} disabled={working || !selectedExamId} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {working ? 'Working…' : 'Publish results'}
          </button>
          <button onClick={unpublishResults} disabled={working || !selectedExamId} className="rounded-lg border bg-white px-4 py-2 text-sm dark:bg-slate-800 disabled:opacity-50">
            {working ? 'Working…' : 'Unpublish results'}
          </button>
          <button onClick={downloadAdmitCard} disabled={!studentId || !selectedExamId} className="rounded-lg border bg-white px-4 py-2 text-sm dark:bg-slate-800 disabled:opacity-50">
            Download admit card (PDF)
          </button>
        </div>
      )}

      {isStaff && selectedExamId && (
        <div className="rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
          <h2 className="font-bold">Failed students — supplementary candidates</h2>
          <p className="text-sm text-slate-500">
            Published results with grade F for this exam, grouped by subject. Register these students for a
            supplementary exam from Exam Management: create a supplementary exam, register them, enter marks,
            calculate and publish. Resit marks are not capped at the pass mark and there is no attempt limit
            in the system — Alfalah&apos;s rule on capping and attempts is not set yet.
          </p>
          {failedLoading ? (
            <p className="mt-3 text-sm text-slate-500">Loading failed results…</p>
          ) : failedError ? (
            <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{failedError}</p>
          ) : failedGroups.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No published failures for this exam yet. (Unpublished results are not shown — publish the exam first.)</p>
          ) : (
            failedGroups.map((g) => (
              <div key={g.subjectCode} className="mt-4">
                <h3 className="text-sm font-semibold">{g.subjectCode} — {g.subjectName} · {g.students.length} failed</h3>
                <div className="mt-1 overflow-x-auto">
                  <table className="w-full min-w-[480px] text-left text-sm">
                    <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-900">
                      <tr><th className="px-3 py-2">Student</th><th className="px-3 py-2">Student No.</th><th className="px-3 py-2">Marks</th><th className="px-3 py-2">Grade</th></tr>
                    </thead>
                    <tbody>
                      {g.students.map((r) => (
                        <tr key={`${r.studentId}-${r.subjectCode}`} className="border-t">
                          <td className="px-3 py-2">{r.studentName}</td>
                          <td className="px-3 py-2">{r.studentNo}</td>
                          <td className="px-3 py-2">{r.marksObtained} / {r.totalMarks}</td>
                          <td className="px-3 py-2">
                            <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-bold text-red-700">{r.grade}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {isStudent && (
        <div className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
          <button onClick={downloadTranscript} disabled={!studentId || results.length === 0} className="rounded-lg border bg-white px-4 py-2 text-sm dark:bg-slate-800 disabled:opacity-50">
            Download transcript (PDF)
          </button>
          <span className="text-sm text-slate-500">Admit cards are available from the Admit Card page.</span>
        </div>
      )}

      {error && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
      {notice && <div role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{notice}</div>}

      {skipped.length > 0 && (
        <div role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <p className="font-semibold">{skipped.length} approved mark(s) were skipped — no grade band covers them, so they have no result yet:</p>
          <ul className="mt-1 list-disc pl-5">
            {skipped.map((s, i) => (
              <li key={i}>
                {s.student_name} · {s.subject_code} — {s.obtained_marks}/{s.total_marks}
                {s.percentage !== null ? ` (${s.percentage}%)` : ''}: {s.reason}
              </li>
            ))}
          </ul>
          <p className="mt-1">Check the grade scale or correct the mark, then calculate again.</p>
        </div>
      )}

      {(visibleGpa !== null || cgpa !== null) && (
        <div className="grid grid-cols-2 gap-4 sm:max-w-md">
          <div className="rounded-xl bg-white p-5 shadow-card dark:bg-slate-800">
            <p className="text-sm text-slate-500">GPA (results shown)</p>
            <p className="text-3xl font-bold">{visibleGpa !== null ? visibleGpa.toFixed(2) : '—'}</p>
          </div>
          <div className="rounded-xl bg-white p-5 shadow-card dark:bg-slate-800">
            <p className="text-sm text-slate-500">CGPA</p>
            <p className="text-3xl font-bold">{cgpa !== null ? cgpa.toFixed(2) : '—'}</p>
          </div>
        </div>
      )}

      {visibleResults.length > 0 && (
        <div className="overflow-x-auto rounded-xl bg-white shadow-card dark:bg-slate-800">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-900">
              <tr><th className="px-4 py-3">Subject</th><th className="px-4 py-3">Marks</th><th className="px-4 py-3">Grade</th><th className="px-4 py-3">Grade Point</th><th className="px-4 py-3">Status</th></tr>
            </thead>
            <tbody>
              {visibleResults.map((r) => (
                <tr key={`${r.studentId}-${r.subjectCode}-${r.examTitle ?? ''}`} className="border-t">
                  <td className="px-4 py-3">{r.subjectCode} — {r.subjectName}<br /><span className="text-xs text-slate-500">{r.studentName} ({r.studentNo}){r.examTitle ? ` · ${r.examTitle}` : ''}</span></td>
                  <td className="px-4 py-3">{r.marksObtained} / {r.totalMarks}</td>
                  <td className="px-4 py-3">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${GRADE_BADGE[r.grade] ?? 'bg-slate-100'}`}>{r.grade}</span>
                  </td>
                  <td className="px-4 py-3">{r.gradePoint.toFixed(1)}</td>
                  <td className="px-4 py-3 text-xs">{r.status === 'PUBLISHED' ? 'Published' : 'Unpublished'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {isStudent && results.length > 0 && (
        <p className="text-sm text-slate-500">
          Use “Download transcript” above for your official result sheet.
        </p>
      )}

      {!loading && !scopeLoading && visibleResults.length === 0 && !error && (
        <p className="text-sm text-slate-500">{isLecturer ? 'No published results found for this student in your subjects yet.' : 'No published results found for this student yet.'}</p>
      )}
    </div>
  );
}
