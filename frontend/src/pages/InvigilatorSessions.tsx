import { useEffect, useState } from 'react';
import {
  API_BASE_URL, examsApi, studentsApi, attendanceApi, apiErrorMessage,
  tokenStore,
} from '../services/api';

// Examination Invigilator — assigned sessions, halls, student lists and
// attendance marking. Uses ONLY endpoints that already exist:
//   GET /api/exams + GET /api/exams/:id (schedules with room + invigilator)
//   GET /api/exams/invigilator/my-sessions (the signed-in invigilator's
//   own sessions — used for the "Only sessions assigned to me" filter,
//   by session id, not by matching the invigilator's name)
//   GET /api/exams/schedules/:id/attendance (existing marks)
//   POST /api/exams/schedules/:id/attendance (bulk upsert — the backend
//   admits the invigilator role with an assignment check)
//   GET /api/students (admits the invigilator role, scoped to students
//   in their assigned sessions)
//   GET /api/exams/schedules/:id/attendance returns the student CODE in
//   the student_id field — the numeric id is resolved through the
//   student list (same workaround as the Attendance page).
// Incident reports are filed from the My Invigilation page
// (POST /api/exams/schedules/:id/incidents); this page only marks
// attendance.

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
const fmtDate = (d: string) => String(d).slice(0, 10);

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Printable room-wise attendance sheet: opens a plain print window
// (no new endpoint, no app CSS change). The invigilator ticks Present /
// Absent / Late on paper and signs at the bottom.
function printAttendanceSheet(opts: {
  title: string; subject: string; date: string; time: string; room: string; invigilator: string;
  rows: Array<{ seat: string; studentNo: string; studentName: string }>;
}): string | null {
  const w = window.open('', '_blank', 'width=900,height=700');
  if (!w) return 'Popup blocked — allow popups for this site to print the attendance sheet.';
  const bodyRows = opts.rows.map((r, i) => (
    `<tr><td>${i + 1}</td><td>${escapeHtml(r.seat)}</td><td>${escapeHtml(r.studentNo)}</td>` +
    `<td>${escapeHtml(r.studentName)}</td><td class="box"></td><td class="box"></td><td class="box"></td><td></td></tr>`
  )).join('');
  w.document.write(
    `<!DOCTYPE html><html><head><title>Attendance sheet — ${escapeHtml(opts.subject)}</title><style>` +
    `body{font-family:Arial,sans-serif;margin:24px;color:#000}h1{font-size:18px;margin:0 0 4px}` +
    `p{font-size:13px;margin:2px 0}table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}` +
    `th,td{border:1px solid #555;padding:6px 8px;text-align:left}th{background:#eee}.box{width:52px}` +
    `.sig{margin-top:28px;font-size:13px}.sig span{display:inline-block;width:220px;border-top:1px solid #000;margin-right:40px;padding-top:4px}` +
    `</style></head><body><h1>Examination Attendance Sheet</h1>` +
    `<p><strong>${escapeHtml(opts.title)}</strong></p>` +
    `<p>${escapeHtml(opts.subject)} · ${escapeHtml(opts.date)} · ${escapeHtml(opts.time)}</p>` +
    `<p>Room: ${escapeHtml(opts.room)} · Invigilator: ${escapeHtml(opts.invigilator)}</p>` +
    `<table><thead><tr><th>#</th><th>Seat</th><th>Student ID</th><th>Student name</th>` +
    `<th>Present</th><th>Absent</th><th>Late</th><th>Signature</th></tr></thead><tbody>${bodyRows}</tbody></table>` +
    `<p>Total students: ${opts.rows.length}</p>` +
    `<div class="sig"><span>Invigilator signature</span><span>Date</span></div>` +
    `<script>window.onload=function(){window.print();}</script></body></html>`,
  );
  w.document.close();
  w.focus();
  return null;
}

interface ExamRow {
  id: number;
  title: string;
  exam_type?: string;
  start_date?: string;
  end_date?: string;
  status?: string;
}

interface ScheduleRow {
  id: number;
  subject_id?: number;
  exam_date: string;
  start_time: string;
  end_time: string;
  subject_code: string;
  subject_title: string;
  room_name?: string | null;
  invigilator?: string | null;
}

// GET /api/exams/schedules/:id/attendance returns a.* plus the student's
// code (s.student_id) — the code overwrites the numeric FK in the row
// object, so the numeric student id is resolved through the student list
// (same workaround as the Attendance page).
interface AttendanceRowRaw {
  student_id: string; // student code, e.g. 001
  full_name: string;
  status: 'present' | 'absent' | 'late';
  room_id?: number | null;
  marked_at?: string;
}

interface StudentOption {
  id: number; // numeric student id (needed by POST /attendance)
  student_id: string; // student code
  full_name: string;
}

interface EditableRow {
  studentId: number;
  studentNo: string;
  fullName: string;
  status: 'present' | 'absent' | 'late';
  roomId?: number | null;
}

export default function InvigilatorSessions() {
  const [exams, setExams] = useState<ExamRow[]>([]);
  const [examId, setExamId] = useState('');
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [scheduleId, setScheduleId] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);
  // Session ids from GET /api/exams/invigilator/my-sessions, loaded
  // when the "Only sessions assigned to me" toggle is switched on.
  // null = not loaded yet (or the fetch failed — the filter then shows
  // every session rather than wrongly hiding the user's own).
  const [mySessionIds, setMySessionIds] = useState<Set<number> | null>(null);
  const [mySessionsLoading, setMySessionsLoading] = useState(false);
  const [students, setStudents] = useState<StudentOption[]>([]);
  const [studentsAvailable, setStudentsAvailable] = useState(true);
  const [rows, setRows] = useState<EditableRow[]>([]);
  // Seat number per numeric student id, for the printed sheet. Loaded
  // with the session; a failure leaves seats blank rather than
  // blocking the attendance list.
  const [seatByStudent, setSeatByStudent] = useState<Map<number, string>>(new Map());
  const [unmatched, setUnmatched] = useState<AttendanceRowRaw[]>([]);
  const [addStudentId, setAddStudentId] = useState('');
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const [{ data: examRes }, stuRes] = await Promise.all([
          examsApi.list({ limit: 500 }),
          studentsApi.list({ limit: 500 }).catch((err) => {
            // GET /api/students admits the invigilator role (scoped to
            // students in their assigned sessions); this only fires if
            // the backend is older than that change or the list fails
            // for another reason. The session list below still works;
            // only attendance marking needs the numeric ids.
            setStudentsAvailable(false);
            setError(`Student list unavailable: ${apiErrorMessage(err)}`);
            return null;
          }),
        ]);
        setExams(examRes.data as unknown as ExamRow[]);
        if (stuRes) {
          setStudents((stuRes.data.data as unknown as StudentOption[]).map((s) => ({
            id: Number(s.id), student_id: String(s.student_id), full_name: String(s.full_name),
          })));
        }
      } catch (err) {
        setError(apiErrorMessage(err));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const loadExam = async (id: string) => {
    setExamId(id);
    setScheduleId('');
    setSchedules([]);
    setRows([]);
    setUnmatched([]);
    setNotice(null);
    if (!id) return;
    setDetailLoading(true);
    try {
      const { data } = await examsApi.get(id);
      const exam = data.data as unknown as { schedules?: ScheduleRow[] };
      // GET /api/exams/:id joins room_allocations, so a session with
      // several allocated rooms comes back once per room — dedupe by
      // schedule id or the same session lists several times.
      const seen = new Set<number>();
      setSchedules((exam.schedules ?? []).filter((s) => {
        if (seen.has(s.id)) return false;
        seen.add(s.id);
        return true;
      }));
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setDetailLoading(false);
    }
  };

  const toggleOnlyMine = async (on: boolean) => {
    setOnlyMine(on);
    if (!on) return;
    if (mySessionIds) return;
    setMySessionsLoading(true);
    try {
      const rows = await apiFetch<Array<{ id: number }>>('/exams/invigilator/my-sessions');
      setMySessionIds(new Set(rows.map((r) => Number(r.id))));
      setError(null);
    } catch (err) {
      // Fall back to showing every session rather than hiding the
      // user's own sessions because the filter data failed to load.
      setMySessionIds(null);
      setError(apiErrorMessage(err));
    } finally {
      setMySessionsLoading(false);
    }
  };

  const loadSchedule = async (id: string) => {
    setScheduleId(id);
    setRows([]);
    setUnmatched([]);
    setNotice(null);
    setSeatByStudent(new Map());
    if (!id) return;
    setDetailLoading(true);
    try {
      const seats = await apiFetch<Array<{ student_id: number; seat_number: string }>>(
        `/exams/schedules/${id}/seating`,
      ).catch(() => []);
      setSeatByStudent(new Map(seats.map((s) => [Number(s.student_id), String(s.seat_number)])));
      const { data } = await attendanceApi.get(Number(id));
      const raw = data.data as unknown as AttendanceRowRaw[];
      const byCode = new Map(students.map((s) => [s.student_id, s]));
      const editable: EditableRow[] = [];
      const missing: AttendanceRowRaw[] = [];
      for (const r of raw) {
        const match = byCode.get(String(r.student_id));
        if (match) {
          editable.push({
            studentId: match.id, studentNo: match.student_id, fullName: r.full_name,
            status: r.status, roomId: r.room_id ?? null,
          });
        } else {
          missing.push(r);
        }
      }
      setRows(editable);
      setUnmatched(missing);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setDetailLoading(false);
    }
  };

  // "Only sessions assigned to me" filters by session id from
  // GET /api/exams/invigilator/my-sessions. The old name match
  // (s.invigilator === user.fullName) hid sessions from invigilators
  // assigned by user id, whose name never appears in the room
  // allocation, and from anyone whose display name differs from the
  // lecturer record. While the ids are loading (or failed), show all.
  const visibleSchedules = onlyMine && mySessionIds
    ? schedules.filter((s) => mySessionIds.has(s.id))
    : schedules;
  const selectedSchedule = schedules.find((s) => String(s.id) === scheduleId);
  const absentCount = rows.filter((r) => r.status === 'absent').length;

  const addStudent = () => {
    const s = students.find((x) => String(x.id) === addStudentId);
    if (!s || rows.some((r) => r.studentId === s.id)) return;
    setRows((prev) => [...prev, { studentId: s.id, studentNo: s.student_id, fullName: s.full_name, status: 'present' }]);
    setAddStudentId('');
  };

  const saveAttendance = async () => {
    if (!scheduleId || rows.length === 0) return;
    setSaving(true);
    setNotice(null);
    try {
      await attendanceApi.mark(Number(scheduleId), rows.map((r) => ({
        student_id: r.studentId, status: r.status, room_id: r.roomId ?? undefined,
      })));
      const absent = rows.filter((r) => r.status === 'absent');
      setNotice(
        absent.length > 0
          ? `Attendance saved: ${rows.length} students, ${absent.length} absent (${absent.map((r) => `${r.fullName} (${r.studentNo})`).join(', ')}) — absent students are reported through this record.`
          : `Attendance saved: all ${rows.length} students present.`,
      );
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <p className="p-4">Loading sessions…</p>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">My Invigilation Sessions</h1>
        <p className="text-sm text-slate-500">
          Your assigned examination sessions, halls and student lists. Mark attendance for the session you are invigilating.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700 dark:bg-red-900/30 dark:text-red-300">{error}</div>
      )}
      {notice && (
        <div className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">{notice}</div>
      )}

      <section className="rounded-xl bg-white p-5 shadow-card dark:bg-slate-800" aria-label="Choose an examination">
        <label className="block text-sm font-medium">
          Examination
          <select value={examId} onChange={(e) => void loadExam(e.target.value)} className={inputCls}>
            <option value="">Select an examination…</option>
            {exams.map((e) => (
              <option key={e.id} value={e.id}>
                {e.title} ({fmtDate(e.start_date ?? '')} – {fmtDate(e.end_date ?? '')}){e.status ? ` — ${e.status}` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={onlyMine} onChange={(e) => void toggleOnlyMine(e.target.checked)} />
          Only sessions assigned to me
        </label>
        {onlyMine && (
          <p className="mt-2 text-xs text-slate-500">
            {mySessionsLoading
              ? 'Loading your assigned sessions…'
              : mySessionIds
                ? 'Showing only the sessions assigned to you.'
                : 'Could not load your assigned sessions, so all sessions are shown.'}
          </p>
        )}
      </section>

      {detailLoading && <p className="p-4">Loading…</p>}

      {examId && !detailLoading && schedules.length === 0 && (
        <section className="rounded-xl bg-white p-5 shadow-card dark:bg-slate-800" aria-label="Scheduled sessions">
          <h2 className="font-semibold">Sessions</h2>
          <p className="mt-3 text-sm text-slate-500">
            No sessions scheduled for this examination yet.
          </p>
        </section>
      )}

      {examId && !detailLoading && schedules.length > 0 && (
        <section className="rounded-xl bg-white p-5 shadow-card dark:bg-slate-800" aria-label="Scheduled sessions">
          <h2 className="font-semibold">Sessions</h2>
          {visibleSchedules.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">
              No sessions assigned to you in this examination{onlyMine ? ' (by invigilator name)' : ''}.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-slate-500">
                    <th className="px-2 py-2">Subject</th>
                    <th className="px-2 py-2">Date</th>
                    <th className="px-2 py-2">Time</th>
                    <th className="px-2 py-2">Hall</th>
                    <th className="px-2 py-2">Invigilator</th>
                    <th className="px-2 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {visibleSchedules.map((s) => (
                    <tr key={s.id} className="border-t border-slate-100 dark:border-slate-700">
                      <td className="px-2 py-2">{s.subject_code} — {s.subject_title}</td>
                      <td className="px-2 py-2">{fmtDate(s.exam_date)}</td>
                      <td className="px-2 py-2">{String(s.start_time).slice(0, 5)} – {String(s.end_time).slice(0, 5)}</td>
                      <td className="px-2 py-2">{s.room_name ?? '—'}</td>
                      <td className="px-2 py-2">{s.invigilator ?? '—'}</td>
                      <td className="px-2 py-2 text-right">
                        <button
                          onClick={() => void loadSchedule(String(s.id))}
                          className={`rounded-lg px-3 py-1.5 text-sm font-medium ${scheduleId === String(s.id) ? 'bg-navy-900 text-white' : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-700'}`}
                        >
                          {scheduleId === String(s.id) ? 'Selected' : 'Open'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {selectedSchedule && (
        <section className="rounded-xl bg-white p-5 shadow-card dark:bg-slate-800" aria-label="Student list and attendance">
          <h2 className="font-semibold">
            {selectedSchedule.subject_code} — {selectedSchedule.subject_title}
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            {fmtDate(selectedSchedule.exam_date)} · {String(selectedSchedule.start_time).slice(0, 5)} – {String(selectedSchedule.end_time).slice(0, 5)}
            {' · '}Hall: {selectedSchedule.room_name ?? '—'}
            {' · '}Invigilator: {selectedSchedule.invigilator ?? '—'}
          </p>

          <div className="mt-3">
            <button
              disabled={!studentsAvailable || students.length === 0}
              onClick={() => {
                const examTitle = exams.find((e) => String(e.id) === examId)?.title ?? `Examination #${examId}`;
                const sheetRows = students
                  .map((s) => ({ seat: seatByStudent.get(s.id) ?? '—', studentNo: s.student_id, studentName: s.full_name }))
                  .sort((a, b) => (a.seat === '—' ? 1 : 0) - (b.seat === '—' ? 1 : 0)
                    || a.seat.localeCompare(b.seat, undefined, { numeric: true }) || a.studentName.localeCompare(b.studentName));
                const blocked = printAttendanceSheet({
                  title: examTitle,
                  subject: `${selectedSchedule.subject_code} — ${selectedSchedule.subject_title}`,
                  date: fmtDate(selectedSchedule.exam_date),
                  time: `${String(selectedSchedule.start_time).slice(0, 5)} – ${String(selectedSchedule.end_time).slice(0, 5)}`,
                  room: selectedSchedule.room_name ?? '—',
                  invigilator: selectedSchedule.invigilator ?? '—',
                  rows: sheetRows,
                });
                if (blocked) setError(blocked);
              }}
              className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50"
            >
              Print attendance sheet
            </button>
            <p className="mt-1 text-xs text-slate-500">Room-wise sheet with seat numbers, student names and Present / Absent / Late boxes to tick on paper. Lists the students in your assigned sessions; students with no seat yet show “—”.</p>
          </div>

          {!studentsAvailable ? (
            <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
              The student list is unavailable (the backend still needs to admit the Invigilator role on GET /api/students), so attendance cannot be marked from here yet. The session and hall above are still visible.
            </p>
          ) : rows.length === 0 && unmatched.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">
              No attendance has been recorded for this session yet. Add the students who are present in the hall below, set each one&apos;s status and save.
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-slate-500">
                    <th className="px-2 py-2">Student</th>
                    <th className="px-2 py-2">ID</th>
                    <th className="px-2 py-2">Seat</th>
                    <th className="px-2 py-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.studentId} className="border-t border-slate-100 dark:border-slate-700">
                      <td className="px-2 py-2">{r.fullName}</td>
                      <td className="px-2 py-2">{r.studentNo}</td>
                      <td className="px-2 py-2">{seatByStudent.get(r.studentId) ?? '—'}</td>
                      <td className="px-2 py-2">
                        <select
                          value={r.status}
                          onChange={(e) => setRows((prev) => prev.map((x) => (x.studentId === r.studentId ? { ...x, status: e.target.value as EditableRow['status'] } : x)))}
                          className="rounded-lg border px-2 py-1 dark:border-slate-600 dark:bg-slate-900"
                        >
                          <option value="present">Present</option>
                          <option value="absent">Absent</option>
                          <option value="late">Late</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                  {unmatched.map((r) => (
                    <tr key={r.student_id} className="border-t border-slate-100 dark:border-slate-700">
                      <td className="px-2 py-2">{r.full_name}</td>
                      <td className="px-2 py-2">{r.student_id}</td>
                      <td className="px-2 py-2 text-slate-500">{r.status} (recorded — student not in the loaded list)</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {studentsAvailable && (
            <div className="mt-4 flex flex-wrap items-end gap-2">
              <label className="block text-sm font-medium">
                Add a student
                <select value={addStudentId} onChange={(e) => setAddStudentId(e.target.value)} className={inputCls}>
                  <option value="">Select a student…</option>
                  {students
                    .filter((s) => !rows.some((r) => r.studentId === s.id))
                    .map((s) => (
                      <option key={s.id} value={s.id}>{s.full_name} ({s.student_id})</option>
                    ))}
                </select>
              </label>
              <button onClick={addStudent} disabled={!addStudentId} className="rounded-lg bg-slate-100 px-4 py-2 text-sm font-medium hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-700">
                Add
              </button>
              <button
                onClick={() => void saveAttendance()}
                disabled={saving || rows.length === 0}
                className="rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white hover:bg-navy-800 disabled:opacity-50"
              >
                {saving ? 'Saving…' : `Save attendance${absentCount > 0 ? ` (${absentCount} absent)` : ''}`}
              </button>
            </div>
          )}

          <p className="mt-4 text-xs text-slate-500">
            Reporting absent students: marking a student &ldquo;Absent&rdquo; above and saving is the absent report — the record is stored with your user id as the marker.
            Incident reports (e.g. cheating, disruption) are filed from the My Invigilation page for your assigned sessions.
          </p>
        </section>
      )}
    </div>
  );
}
