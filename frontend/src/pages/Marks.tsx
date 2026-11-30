import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import api, {
  examsApi, marksApi, subjectsApi, Exam, RosterRow, normalizeExam, normalizeRosterRow,
  apiErrorMessage,
} from '../services/api';
import { useAuth } from '../context/AuthContext';

interface ScheduleOption {
  id: string;
  subjectId: string;
  subjectCode: string;
  subjectTitle: string;
  examDate: string;
}

const STATUS_LABEL: Record<RosterRow['status'], string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  hod_verified: 'Verified by HoD',
  approved: 'Approved',
  rejected: 'Rejected — needs correction',
};

export default function Marks() {
  const { examId } = useParams<{ examId: string }>();
  const { hasRole, user } = useAuth();
  const canApprove = hasRole('SUPER_ADMIN', 'EXAM_OFFICER', 'EXAM_CONTROLLER');
  // Department Heads verify submitted marks before an officer may approve
  // them; a Super Admin may verify too (fallback when a department has
  // no head linked). Officers/Controllers cannot verify.
  const canVerify = hasRole('SUPER_ADMIN', 'DEPARTMENT_HEAD');
  // Lecturers may only enter marks for their own subjects — the backend
  // enforces this on POST /marks/bulk (lecturerOwnsSubject, 403 otherwise)
  // but GET /marks/roster is unscoped, so filter the subject picker here
  // to the lecturer's assigned subjects so they never pick another
  // lecturer's subject. null = not a lecturer, or not loaded yet.
  const isLecturer = hasRole('LECTURER');
  const [mySubjectIds, setMySubjectIds] = useState<Set<number> | null>(null);
  const [exams, setExams] = useState<Exam[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string>(examId ?? '');
  const [schedules, setSchedules] = useState<ScheduleOption[]>([]);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [rows, setRows] = useState<RosterRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [confirmReject, setConfirmReject] = useState(false);
  // Correction requests for approved marks (locked — they can only change
  // through the correction flow, POST /api/marks/:id/corrections).
  const [correctionFor, setCorrectionFor] = useState<string | null>(null);
  const [correctionTotal, setCorrectionTotal] = useState(100);
  const [correctionValue, setCorrectionValue] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [pendingCorrections, setPendingCorrections] = useState<Set<string>>(new Set());

  useEffect(() => {
    examsApi.list({ limit: 200 }).then(
      ({ data }) => setExams(
        (data.data as unknown as Record<string, unknown>[])
          .map(normalizeExam)
          .filter((e) => e.status !== 'CANCELLED'),
      ),
      () => setError('Could not load the exam list.'),
    );
    if (isLecturer && user?.lecturerId) {
      subjectsApi.list({ lecturer_id: Number(user.lecturerId), limit: 500 }).then(
        ({ data }) => setMySubjectIds(new Set(
          (data.data as unknown as Array<{ id: number }>).map((s) => Number(s.id)),
        )),
        () => setMySubjectIds(new Set()),
      );
    } else if (isLecturer) {
      // Lecturer with no linked lecturer profile: fail closed with an
      // empty scope instead of leaving mySubjectIds null forever (which
      // used to leave the subject picker showing every subject).
      setMySubjectIds(new Set());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Subjects scheduled for the selected exam (GET /api/exams/:id).
  // While the lecturer's own subjects are still loading (mySubjectIds
  // null), show nothing: the unfiltered list used to expose every
  // lecturer's subjects in the picker and could auto-select one of them.
  useEffect(() => {
    if (!selectedExamId) { setSchedules([]); setSelectedSubjectId(''); return; }
    if (isLecturer && mySubjectIds === null) { setSchedules([]); setSelectedSubjectId(''); return; }
    examsApi.get(selectedExamId).then(
      ({ data }) => {
        const raw = data.data as unknown as Record<string, unknown>;
        const list = (raw.schedules as Array<Record<string, unknown>> | undefined ?? []).map((s) => ({
          id: String(s.id ?? ''),
          subjectId: String(s.subject_id ?? ''),
          subjectCode: String(s.subject_code ?? ''),
          subjectTitle: String(s.subject_title ?? ''),
          examDate: String(s.exam_date ?? '').slice(0, 10),
        })).filter((s) => !isLecturer || !mySubjectIds || mySubjectIds.has(Number(s.subjectId)));
        setSchedules(list);
        setSelectedSubjectId(list.length === 1 ? list[0].subjectId : '');
      },
      () => setError('Could not load the exam timetable.'),
    );
  }, [selectedExamId, mySubjectIds]);

  const loadRoster = async (eId: string, sId: string) => {
    setLoading(true);
    try {
      const { data } = await marksApi.roster(eId, sId);
      setRows((data.data as unknown as Record<string, unknown>[]).map(normalizeRosterRow));
      setError(null);
      // Which approved marks already have a correction awaiting review?
      try {
        const corr = await api.get<{ data: Array<Record<string, unknown>> }>('/marks/corrections?status=pending');
        setPendingCorrections(new Set(
          (corr.data.data ?? []).map((c) => String(c.mark_id)),
        ));
      } catch {
        setPendingCorrections(new Set());
      }
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!selectedExamId || !selectedSubjectId) { setRows([]); return; }
    loadRoster(selectedExamId, selectedSubjectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedExamId, selectedSubjectId]);

  const selectedExam = exams.find((e) => e.id === selectedExamId);
  const selectedSchedule = schedules.find((s) => s.subjectId === selectedSubjectId);

  const setMark = (studentPk: string, value: string) => {
    const n = value === '' ? null : Number(value);
    setRows((prev) => prev.map((r) =>
      r.studentPk === studentPk
        ? { ...r, marksObtained: n !== null && Number.isFinite(n) ? n : null }
        : r,
    ));
  };

  const validateAll = (): string | null => {
    if (!selectedExam || !selectedSubjectId) return 'Choose an exam and a subject first.';
    for (const r of rows) {
      if (r.marksObtained === null) return `Enter a mark for ${r.studentName} (${r.studentNo}), or 0 for absent-with-mark.`;
      // Cap against this row's own total, not a hardcoded 100: a mark
      // created with a different total would otherwise be accepted here
      // and then silently skipped by POST /marks/bulk.
      if (r.marksObtained < 0 || r.marksObtained > r.totalMarks) {
        return `${r.studentName}: marks must be between 0 and ${r.totalMarks}.`;
      }
    }
    return null;
  };

  // Save the whole class as drafts: POST /api/marks/bulk.
  // Locked rows (approved/submitted) are skipped by the API and reported
  // in `skipped` — surface them instead of pretending they were saved.
  const saveDrafts = async () => {
    const v = validateAll();
    if (v) { setError(v); return; }
    setSaving(true);
    try {
      const { data } = await marksApi.bulk(
        selectedExamId,
        selectedSubjectId,
        rows.map((r) => ({ student_id: Number(r.studentPk), obtained_marks: r.marksObtained! })),
      );
      const skipped = (data as unknown as { skipped?: Array<{ student_id: number; error: string }> }).skipped ?? [];
      if (skipped.length) {
        const names = skipped.map((s) => {
          const row = rows.find((r) => Number(r.studentPk) === Number(s.student_id));
          return row ? `${row.studentName}: ${s.error}` : s.error;
        });
        setError(`${skipped.length} mark(s) were not saved:\n${names.join('\n')}`);
      } else {
        setNotice('Marks saved as drafts.');
        setError(null);
      }
      await loadRoster(selectedExamId, selectedSubjectId);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  // Submit every draft row for approval: POST /api/marks/:id/submit.
  const submitMarks = async () => {
    const v = validateAll();
    if (v) { setError(v); return; }
    setSaving(true);
    try {
      await saveDraftsQuiet();
      const { data } = await marksApi.roster(selectedExamId, selectedSubjectId);
      const fresh = (data.data as unknown as Record<string, unknown>[]).map(normalizeRosterRow);
      const drafts = fresh.filter((r) => r.status === 'draft' && r.markId);
      if (!drafts.length) { setError('No draft marks to submit — save them first.'); return; }
      await Promise.all(drafts.map((r) => marksApi.submit(r.markId!)));
      setNotice('Marks submitted for review. The Department Head must verify them before an Examination Officer approves them.');
      setError(null);
      await loadRoster(selectedExamId, selectedSubjectId);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  // Save without touching notice/loading state (used before submit).
  const saveDraftsQuiet = async () => {
    await marksApi.bulk(
      selectedExamId,
      selectedSubjectId,
      rows.map((r) => ({ student_id: Number(r.studentPk), obtained_marks: r.marksObtained! })),
    );
  };

  // Verify every submitted row: POST /api/marks/:id/verify. Only the
  // Department Head of the subject's department (or a Super Admin) may
  // do this; verified marks are then ready for officer approval.
  const verifyMarks = async () => {
    setSaving(true);
    try {
      const targets = rows.filter((r) => r.status === 'submitted' && r.markId);
      if (!targets.length) { setError('No submitted marks awaiting Department Head verification.'); return; }
      const settled = await Promise.allSettled(targets.map((r) => marksApi.verify(r.markId!)));
      const failed = settled.filter((r) => r.status === 'rejected').length;
      await loadRoster(selectedExamId, selectedSubjectId);
      if (failed) {
        setError(`${failed} of ${targets.length} mark(s) could not be verified — they may belong to another department or have changed state. The rest were verified.`);
      } else {
        setNotice('Marks verified by the Department Head. An Examination Officer can now approve them.');
      }
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const approveMarks = async () => {
    setSaving(true);
    try {
      // Only HoD-verified marks can be approved — submitted marks must be
      // verified by the Department Head first.
      const targets = rows.filter((r) => r.status === 'hod_verified' && r.markId);
      if (!targets.length) { setError('No marks verified by the Department Head yet.'); return; }
      // allSettled, not Promise.all: one mark failing (e.g. it changed
      // state while approving) must not hide the ones that succeeded,
      // and the roster must be reloaded either way so the table shows
      // what actually happened.
      const settled = await Promise.allSettled(targets.map((r) => marksApi.approve(r.markId!)));
      const failed = settled.filter((r) => r.status === 'rejected').length;
      await loadRoster(selectedExamId, selectedSubjectId);
      if (failed) {
        setError(`${failed} of ${targets.length} mark(s) could not be approved — they may have changed state. The rest were approved.`);
      } else {
        setNotice('Marks approved. Grades and GPA will be calculated on publication.');
        setConfirmApprove(false);
      }
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const rejectMarks = async () => {
    setSaving(true);
    try {
      // Submitted or HoD-verified marks can be sent back.
      const targets = rows.filter((r) => (r.status === 'submitted' || r.status === 'hod_verified') && r.markId);
      if (!targets.length) { setError('No marks to reject.'); return; }
      const settled = await Promise.allSettled(targets.map((r) => marksApi.reject(r.markId!, rejectReason || undefined)));
      const failed = settled.filter((r) => r.status === 'rejected').length;
      await loadRoster(selectedExamId, selectedSubjectId);
      if (failed) {
        setError(`${failed} of ${targets.length} mark(s) could not be rejected — they may have changed state. The rest were rejected.`);
      } else {
        setNotice('Marks rejected and sent back for correction.');
        setConfirmReject(false);
        setRejectReason('');
      }
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  // Request a correction to an APPROVED mark: POST /api/marks/:id/corrections.
  // The mark stays approved and unchanged until an officer approves it.
  const requestCorrection = async () => {
    if (!correctionFor) return;
    const value = Number(correctionValue);
    if (!Number.isFinite(value) || value < 0 || value > correctionTotal) { setError(`Enter a valid corrected mark (0–${correctionTotal}).`); return; }
    if (!correctionReason.trim()) { setError('Give a reason for the correction.'); return; }
    setSaving(true);
    try {
      await api.post(`/marks/${correctionFor}/corrections`, {
        proposed_value: value, reason: correctionReason.trim(),
      });
      setNotice('Correction requested. An Examination Officer will review it before the mark changes.');
      setError(null);
      setPendingCorrections((prev) => new Set(prev).add(correctionFor));
      setCorrectionFor(null);
      setCorrectionValue('');
      setCorrectionReason('');
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const filled = rows.filter((r) => r.marksObtained !== null).length;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Marks Entry</h1>
        <p className="text-sm text-slate-500">
          Lecturers enter marks out of 100. Save drafts, then submit; the Department Head verifies submitted
          marks, then an Examination Officer approves them. Approved marks are locked and can only change
          through a correction request reviewed by an Examination Officer.
        </p>
        {selectedExam?.examType === 'supplementary' && (
          <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
            Supplementary exam — marks are capped at 50% (grade E). A score above 50 is recorded as 50.
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-3">
        <label className="block w-full max-w-md text-sm font-medium">Exam
          <select
            value={selectedExamId}
            onChange={(e) => setSelectedExamId(e.target.value)}
            className="mt-1 w-full rounded-lg border bg-white px-3 py-2 dark:bg-slate-800"
          >
            <option value="">— Select an exam —</option>
            {exams.map((e) => (
              <option key={e.id} value={e.id}>{e.title} · {e.examType} · {e.startDate}</option>
            ))}
          </select>
        </label>
        <label className="block w-full max-w-md text-sm font-medium">Subject
          <select
            value={selectedSubjectId}
            onChange={(e) => setSelectedSubjectId(e.target.value)}
            disabled={!schedules.length}
            className="mt-1 w-full rounded-lg border bg-white px-3 py-2 dark:bg-slate-800 disabled:opacity-50"
          >
            <option value="">— Select a subject —</option>
            {schedules.map((s) => (
              <option key={s.subjectId} value={s.subjectId}>{s.subjectCode} — {s.subjectTitle} · {s.examDate}</option>
            ))}
          </select>
        </label>
      </div>

      {error && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
      {isLecturer && !user?.lecturerId && (
        <p className="text-sm text-slate-500">No lecturer profile is linked to your account, so no subjects are available. Contact the Examination Office.</p>
      )}
      {isLecturer && user?.lecturerId && mySubjectIds !== null && selectedExamId && schedules.length === 0 && !error && (
        <p className="text-sm text-slate-500">None of your assigned subjects are scheduled in this examination.</p>
      )}
      {notice && <div role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{notice}</div>}

      {selectedExam && selectedSchedule && (
        <div className="rounded-xl bg-white p-5 shadow-card dark:bg-slate-800">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h2 className="font-bold">{selectedExam.title}</h2>
              <p className="text-sm text-slate-500">{selectedSchedule.subjectCode} — {selectedSchedule.subjectTitle} · {rows.length > 0 && rows.every((r) => r.totalMarks === rows[0].totalMarks) ? `Total ${rows[0].totalMarks} marks` : 'Marks out of each student’s total'} · {filled}/{rows.length} entered</p>
            </div>
            <div className="ml-auto flex flex-wrap gap-2">
              <button onClick={saveDrafts} disabled={saving || loading} className="rounded-lg border px-4 py-2 text-sm font-semibold disabled:opacity-50">
                {saving ? 'Saving…' : 'Save drafts'}
              </button>
              <button onClick={submitMarks} disabled={saving || loading} className="rounded-lg bg-navy-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {saving ? 'Saving…' : 'Submit for approval'}
              </button>
              {canVerify && (
                <button onClick={verifyMarks} disabled={saving || loading} className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                  {saving ? 'Saving…' : 'Verify as HoD'}
                </button>
              )}
              {canApprove && (
                <>
                  <button onClick={() => setConfirmApprove(true)} disabled={saving || rows.length === 0} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                    Approve marks
                  </button>
                  <button onClick={() => setConfirmReject(true)} disabled={saving || rows.length === 0} className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                    Reject
                  </button>
                </>
              )}
            </div>
          </div>

          {loading ? (
            <p className="mt-4 text-sm text-slate-500">Loading students…</p>
          ) : rows.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">No students are enrolled for this subject yet.</p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-900">
                  <tr><th className="px-3 py-2">Student</th><th className="px-3 py-2">Student No.</th><th className="px-3 py-2">Marks</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Correction</th></tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.studentPk} className="border-t">
                      <td className="px-3 py-2">{r.studentName}</td>
                      <td className="px-3 py-2">{r.studentNo}</td>
                      <td className="px-3 py-2">
                        <input
                          type="number" min={0} max={r.totalMarks} step={0.5}
                          value={r.marksObtained ?? ''}
                          onChange={(e) => setMark(r.studentPk, e.target.value)}
                          aria-label={`Marks for ${r.studentName}`}
                          disabled={r.status === 'approved' || r.status === 'submitted' || r.status === 'hod_verified'}
                          title={r.status === 'approved' ? 'Approved marks are locked — request a correction instead' : r.status === 'submitted' ? 'Submitted marks are locked until an officer rejects them back' : r.status === 'hod_verified' ? 'Verified marks are locked until an officer approves or rejects them' : undefined}
                          className="w-28 rounded-lg border px-2 py-1.5 disabled:opacity-50"
                        />
                      </td>
                      <td className="px-3 py-2 text-xs">{STATUS_LABEL[r.status]}</td>
                      <td className="px-3 py-2 text-xs">
                        {r.status === 'approved' && r.markId && (
                          pendingCorrections.has(r.markId)
                            ? <span className="text-amber-600">Correction pending review</span>
                            : (
                              <button
                                onClick={() => { setCorrectionFor(r.markId!); setCorrectionTotal(r.totalMarks); setCorrectionValue(String(r.marksObtained ?? '')); setCorrectionReason(''); }}
                                className="rounded-lg border px-2 py-1 font-semibold text-navy-600 hover:underline"
                              >
                                Request correction
                              </button>
                            )
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {confirmApprove && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="alertdialog" aria-modal="true" aria-label="Confirm approval">
          <div className="w-full max-w-md rounded-xl bg-white p-6 dark:bg-slate-800">
            <h2 className="text-lg font-bold">Approve these marks?</h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Only marks verified by the Department Head are approved. Approved marks are locked for lecturers and feed GPA / result
              calculation; changing one afterwards needs a correction request.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button onClick={() => setConfirmApprove(false)} className="rounded-lg border px-4 py-2 text-sm">Cancel</button>
              <button onClick={approveMarks} disabled={saving} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white">Approve</button>
            </div>
          </div>
        </div>
      )}

      {correctionFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="alertdialog" aria-modal="true" aria-label="Request mark correction">
          <div className="w-full max-w-md rounded-xl bg-white p-6 dark:bg-slate-800">
            <h2 className="text-lg font-bold">Request a correction</h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              This mark is approved and locked. The corrected value applies only after an Examination Officer
              approves the request; the original value is kept in the mark history.
            </p>
            <label className="mt-4 block text-sm font-medium">Corrected marks (0–{correctionTotal})
              <input
                type="number" min={0} max={correctionTotal} step={0.5}
                value={correctionValue}
                onChange={(e) => setCorrectionValue(e.target.value)}
                className="mt-1 w-full rounded-lg border px-3 py-2"
              />
            </label>
            <label className="mt-4 block text-sm font-medium">Reason (required)
              <input
                value={correctionReason}
                onChange={(e) => setCorrectionReason(e.target.value)}
                placeholder="e.g. re-checked the answer sheet: Q3 was marked wrong"
                className="mt-1 w-full rounded-lg border px-3 py-2"
              />
            </label>
            <div className="mt-6 flex justify-end gap-2">
              <button onClick={() => setCorrectionFor(null)} className="rounded-lg border px-4 py-2 text-sm">Cancel</button>
              <button onClick={requestCorrection} disabled={saving} className="rounded-lg bg-navy-600 px-4 py-2 text-sm font-semibold text-white">Submit request</button>
            </div>
          </div>
        </div>
      )}

      {confirmReject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="alertdialog" aria-modal="true" aria-label="Confirm rejection">
          <div className="w-full max-w-md rounded-xl bg-white p-6 dark:bg-slate-800">
            <h2 className="text-lg font-bold">Reject these marks?</h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              The marks go back to draft so the lecturer can correct them.
            </p>
            <label className="mt-4 block text-sm font-medium">Reason (optional)
              <input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="e.g. marks do not match the answer sheets" className="mt-1 w-full rounded-lg border px-3 py-2" />
            </label>
            <div className="mt-6 flex justify-end gap-2">
              <button onClick={() => setConfirmReject(false)} className="rounded-lg border px-4 py-2 text-sm">Cancel</button>
              <button onClick={rejectMarks} disabled={saving} className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white">Reject</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
