import { useEffect, useState } from 'react';
import {
  API_BASE_URL, apiErrorMessage, subjectsApi, tokenStore,
} from '../services/api';
import { useAuth } from '../context/AuthContext';

// Class attendance — lecture attendance per subject, the data behind the
// 75% rule (a student needs at least 75% in EACH SUBJECT to sit that
// subject's exam; exactly 75% passes). This is NOT the exam-day
// Attendance page: a session here is one class held on one date, and a
// student with no record for a session counts as absent for it.
//
// NOTE (coordinator): this page is not wired into App.tsx / Sidebar.tsx
// yet — those files belong to the coordinator. Suggested wiring:
//   Route: <Route path="/class-attendance" element={<ClassAttendance />} />
//   Sidebar (SUPER_ADMIN, EXAM_OFFICER, LECTURER):
//     { to: '/class-attendance', label: 'Class Attendance', icon: '📋' }
//   AuthContext ROLE_ROUTES: add '/class-attendance' to EXAM_OFFICER and
//   LECTURER (SUPER_ADMIN already has '*').
// New endpoints are called with fetch (not services/api.ts) because the
// API service file is owned by the coordinator; API_BASE_URL and
// tokenStore are the exported pieces it provides.

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenStore.get() ?? ''}`,
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json().catch(() => ({}))) as {
    success?: boolean; error?: string; message?: string; data?: T;
  };
  if (!res.ok || body.success === false) {
    throw new Error(body.error ?? body.message ?? `Request failed (${res.status})`);
  }
  return body.data as T;
}

const inputCls = 'mt-1 w-full rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900';
const today = () => new Date().toISOString().slice(0, 10);

interface SubjectRow {
  id: number;
  code: string;
  title: string;
}

interface SessionRow {
  id: number;
  session_date: string;
  lecturer_name?: string | null;
  marked_count?: number;
}

interface PercentageRow {
  student_id: number;
  student_no: string;
  full_name: string;
  present: number;
  total: number;
  percentage: number | null;
  eligible: boolean;
}

interface RecordRow {
  student_id: number;
  student_no: string;
  full_name: string;
  status: 'present' | 'absent' | 'late' | null;
}

interface EditableRow {
  studentId: number;
  studentNo: string;
  fullName: string;
  status: 'present' | 'absent' | 'late';
}

function eligibilityLabel(r: PercentageRow): string {
  if (r.total === 0) return 'No sessions yet';
  return r.eligible ? 'Eligible' : 'Below 75%';
}

export default function ClassAttendance() {
  const { hasRole } = useAuth();
  const isLecturer = hasRole('LECTURER');
  const [subjects, setSubjects] = useState<SubjectRow[]>([]);
  const [subjectId, setSubjectId] = useState('');
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [sessionId, setSessionId] = useState('');
  const [percentages, setPercentages] = useState<PercentageRow[]>([]);
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [newDate, setNewDate] = useState(today());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        // Lecturers get only their own subjects from the backend; staff
        // get all subjects.
        const { data } = await subjectsApi.list({ limit: 500 });
        setSubjects((data.data as unknown as SubjectRow[]).map((s) => ({
          id: Number(s.id), code: String(s.code), title: String(s.title),
        })));
        setError(null);
      } catch (err) {
        setError(apiErrorMessage(err));
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadSubject = async (id: string) => {
    setSubjectId(id);
    setSessionId('');
    setSessions([]);
    setPercentages([]);
    setRows([]);
    setNotice(null);
    if (!id) return;
    try {
      const [sess, pct] = await Promise.all([
        apiFetch<SessionRow[]>(`/class-attendance/subjects/${id}/sessions`),
        apiFetch<PercentageRow[]>(`/class-attendance/subjects/${id}/percentages`),
      ]);
      setSessions(sess);
      setPercentages(pct);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load class attendance.');
    }
  };

  const reloadPercentages = async () => {
    if (!subjectId) return;
    const pct = await apiFetch<PercentageRow[]>(`/class-attendance/subjects/${subjectId}/percentages`);
    setPercentages(pct);
  };

  const createSession = async () => {
    if (!subjectId || !newDate) return;
    setCreating(true);
    try {
      const created = await apiFetch<SessionRow>(`/class-attendance/subjects/${subjectId}/sessions`, {
        method: 'POST',
        body: JSON.stringify({ session_date: newDate }),
      });
      setSessions([created, ...sessions]);
      setSessionId(String(created.id));
      setNotice(`Session created for ${newDate}. Mark each student below and save.`);
      setError(null);
      await loadSession(String(created.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create the session.');
    } finally {
      setCreating(false);
    }
  };

  const loadSession = async (id: string) => {
    setSessionId(id);
    setRows([]);
    setNotice(null);
    if (!id) return;
    try {
      const { records } = await apiFetch<{ session: SessionRow; records: RecordRow[] }>(
        `/class-attendance/sessions/${id}/records`,
      );
      // Unmarked students start as 'present' (same as the exam-day
      // Attendance page); change any row before saving.
      setRows(records.map((r) => ({
        studentId: Number(r.student_id),
        studentNo: String(r.student_no),
        fullName: String(r.full_name),
        status: (r.status ?? 'present') as EditableRow['status'],
      })));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load the session.');
    }
  };

  const save = async () => {
    if (!sessionId || rows.length === 0) {
      setError('There is nobody to mark for this session yet — enrol students in the subject first.');
      return;
    }
    setSaving(true);
    try {
      await apiFetch(`/class-attendance/sessions/${sessionId}/records`, {
        method: 'POST',
        body: JSON.stringify({
          records: rows.map((r) => ({ student_id: r.studentId, status: r.status })),
        }),
      });
      await reloadPercentages();
      setNotice(`Attendance saved for ${rows.length} student(s).`);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save attendance.');
    } finally {
      setSaving(false);
    }
  };

  const selectedSubject = subjects.find((s) => String(s.id) === subjectId);
  const selectedSession = sessions.find((s) => String(s.id) === sessionId);
  const present = rows.filter((r) => r.status === 'present').length;
  const absent = rows.filter((r) => r.status === 'absent').length;
  const late = rows.filter((r) => r.status === 'late').length;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Class Attendance</h1>
        <p className="text-sm text-slate-500">
          {isLecturer
            ? 'Mark attendance for your classes — a student needs at least 75% in each subject to sit that subject’s exam.'
            : 'Pick a subject, hold a class session, then mark each enrolled student present, absent or late.'}
        </p>
      </div>

      {error && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
      {notice && <div role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{notice}</div>}

      <div className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
        <label className="text-sm font-medium">Subject
          <select value={subjectId} onChange={(e) => loadSubject(e.target.value)} className={`${inputCls} w-72 max-w-full`}>
            <option value="">Choose a subject…</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>{s.code} — {s.title}</option>
            ))}
          </select>
        </label>
        {subjectId && (
          <>
            <label className="text-sm font-medium">New session date
              <input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} className={`${inputCls} w-48 max-w-full`} />
            </label>
            <button onClick={createSession} disabled={creating || !newDate} className="rounded-lg bg-navy-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
              {creating ? 'Creating…' : '+ Create session'}
            </button>
          </>
        )}
      </div>

      {loading && <p className="text-sm text-slate-500">Loading…</p>}

      {selectedSubject && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-4 rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
            <div>
              <h2 className="font-bold">{selectedSubject.code} — {selectedSubject.title}</h2>
              <p className="text-sm text-slate-500">
                {sessions.length === 0
                  ? 'No sessions held yet — create the first session above. Until a session is held, nobody is blocked from the exam.'
                  : `${sessions.length} session(s) held · A student with no record for a session counts as absent for it · Late counts as not present`}
              </p>
            </div>
            <label className="ml-auto text-sm font-medium">Session
              <select value={sessionId} onChange={(e) => loadSession(e.target.value)} className={`${inputCls} w-64 max-w-full`}>
                <option value="">Choose a session to mark…</option>
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {String(s.session_date).slice(0, 10)}
                    {s.lecturer_name ? ` · ${s.lecturer_name}` : ''}
                    {s.marked_count != null ? ` · ${s.marked_count} marked` : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {selectedSession && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-4 rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  Session {String(selectedSession.session_date).slice(0, 10)} ·
                  Present: <strong>{present}</strong> · Absent: <strong>{absent}</strong> · Late: <strong>{late}</strong>
                </p>
                <button onClick={save} disabled={saving || rows.length === 0} className="ml-auto rounded-lg bg-navy-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                  {saving ? 'Saving…' : `Save attendance (${rows.length})`}
                </button>
              </div>

              {rows.length === 0 ? (
                <p className="rounded-xl bg-white p-6 text-center text-sm text-slate-500 shadow-card dark:bg-slate-800">
                  No students are enrolled in this subject yet, so there is nobody to mark.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-xl bg-white shadow-card dark:bg-slate-800">
                  <table className="w-full min-w-[560px] text-left text-sm">
                    <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-900">
                      <tr><th className="px-4 py-3">Student</th><th className="px-4 py-3">Student No.</th><th className="px-4 py-3">Status</th></tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.studentId} className="border-t">
                          <td className="px-4 py-3">{r.fullName}</td>
                          <td className="px-4 py-3">{r.studentNo}</td>
                          <td className="px-4 py-3">
                            <select
                              value={r.status}
                              onChange={(e) => setRows(rows.map((x) => (x.studentId === r.studentId ? { ...x, status: e.target.value as EditableRow['status'] } : x)))}
                              className="rounded-lg border px-2 py-1 dark:border-slate-600 dark:bg-slate-900"
                            >
                              <option value="present">Present</option>
                              <option value="absent">Absent</option>
                              <option value="late">Late</option>
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <div className="overflow-x-auto rounded-xl bg-white shadow-card dark:bg-slate-800">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-900">
                <tr>
                  <th className="px-4 py-3">Student</th>
                  <th className="px-4 py-3">Student No.</th>
                  <th className="px-4 py-3">Present</th>
                  <th className="px-4 py-3">Sessions</th>
                  <th className="px-4 py-3">Attendance</th>
                  <th className="px-4 py-3">Exam eligibility</th>
                </tr>
              </thead>
              <tbody>
                {percentages.length === 0 ? (
                  <tr className="border-t">
                    <td colSpan={6} className="px-4 py-6 text-center text-sm text-slate-500">
                      No students are enrolled in this subject yet.
                    </td>
                  </tr>
                ) : percentages.map((r) => (
                  <tr key={r.student_id} className="border-t">
                    <td className="px-4 py-3">{r.full_name}</td>
                    <td className="px-4 py-3">{r.student_no}</td>
                    <td className="px-4 py-3">{r.present}</td>
                    <td className="px-4 py-3">{r.total}</td>
                    <td className="px-4 py-3">{r.percentage == null ? '—' : `${r.percentage}%`}</td>
                    <td className="px-4 py-3">
                      <span className={
                        r.total === 0
                          ? 'text-slate-500'
                          : r.eligible
                            ? 'font-semibold text-emerald-700'
                            : 'font-semibold text-red-700'
                      }>
                        {eligibilityLabel(r)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
