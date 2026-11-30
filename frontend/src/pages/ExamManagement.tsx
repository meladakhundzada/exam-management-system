import { useEffect, useState } from 'react';
import {
  API_BASE_URL, apiErrorMessage, attendanceApi, departmentsApi, examsApi,
  feesApi, formatAfn, lecturersApi, studentsApi, subjectsApi, tokenStore,
} from '../services/api';
import { useAuth } from '../context/AuthContext';

// Staff page for the exam-management endpoints added in migration 008
// (backend/src/routes/exams.js): exam registration, invigilator
// assignment, per-student seating and incident reports. Registration is
// staff-only by design — students do not self-register.
//
// NOTE (coordinator): this page is not wired into App.tsx / Sidebar.tsx
// yet — those files belong to the coordinator. Suggested wiring:
//   Route: <Route path="/exam-management" element={<ExamManagement />} />
//   Sidebar (SUPER_ADMIN, EXAM_OFFICER, LECTURER): { to: '/exam-management',
//     label: 'Exam Management', icon: '🪑' }
//   AuthContext ROLE_ROUTES: add '/exam-management' to EXAM_OFFICER and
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

interface ExamRow {
  id: number;
  title: string;
  start_date?: string;
  end_date?: string;
  status?: string;
  schedules?: ScheduleRow[];
}

interface ScheduleRow {
  id: number;
  exam_id: number;
  subject_id: number;
  exam_date: string;
  start_time: string;
  end_time: string;
  subject_code: string;
  subject_title: string;
  room_name?: string | null;
  invigilator?: string | null;
}

interface RegistrationRow {
  id: number;
  student_id: number;
  student_no: string;
  full_name: string;
  email: string;
  department_name: string;
  status: string;
}

interface BulkResult {
  registered: number;
  already_registered: number;
  skipped_conflict: number;
  total_candidates: number;
  skipped_attendance?: number;
  attendance_blocked?: Array<{ full_name: string; student_no: string; subject_code: string; percentage: number }>;
}

interface InvigilatorRow {
  id: number;
  lecturer_id?: number | null;
  user_id?: number | null;
  lecturer_name?: string | null;
  employee_id?: string | null;
  user_name?: string | null;
  user_email?: string | null;
}

interface SeatRow {
  id: number;
  student_id: number;
  student_no: string;
  student_name: string;
  seat_number: string;
  room_id?: number | null;
  room_name?: string | null;
}

interface IncidentRow {
  id: number;
  type: string;
  description: string;
  status: string;
  student_id?: number | null;
  student_no?: string | null;
  student_name?: string | null;
  reported_by_name?: string | null;
  created_at: string;
}

const fmtDate = (d: string) => String(d).slice(0, 10);
const fmtTime = (t: string) => String(t).slice(0, 5);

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

export default function ExamManagement() {
  const { hasRole } = useAuth();
  // Page access: the Examination Controller has /exam-management in
  // ROLE_ROUTES and backend MANAGE rights (invigilator assignment,
  // registration cancellation, seat removal, incident status), so they
  // get the page too — but NOT the filing forms below: POST
  // /registrations, POST /seating and POST /incidents are
  // MANAGE_OR_LECTURER / INCIDENT_ROLES, which admit super_admin,
  // exam_officer and lecturer only (the controller 403s there).
  const canManage = hasRole('SUPER_ADMIN', 'EXAM_OFFICER', 'LECTURER', 'EXAM_CONTROLLER');
  // MANAGE in backend/src/routes/exams.js: super_admin, exam_officer,
  // exam_controller — the roles allowed to assign/remove invigilators,
  // cancel registrations, remove seats and change incident status.
  const isStaff = hasRole('SUPER_ADMIN', 'EXAM_OFFICER', 'EXAM_CONTROLLER');
  // Filing forms (single + bulk registration, seating, incident reports,
  // schedule creation) are MANAGE_OR_LECTURER / INCIDENT_ROLES:
  // super_admin, exam_officer, lecturer only.
  const canFile = hasRole('SUPER_ADMIN', 'EXAM_OFFICER', 'LECTURER');
  const [exams, setExams] = useState<ExamRow[]>([]);
  const [examId, setExamId] = useState('');
  const [exam, setExam] = useState<ExamRow | null>(null);
  const [registrations, setRegistrations] = useState<RegistrationRow[]>([]);
  const [scheduleId, setScheduleId] = useState('');
  const [invigilators, setInvigilators] = useState<InvigilatorRow[]>([]);
  const [seating, setSeating] = useState<SeatRow[]>([]);
  const [incidents, setIncidents] = useState<IncidentRow[]>([]);
  const [students, setStudents] = useState<Array<{ id: string; studentNo: string; fullName: string }>>([]);
  const [lecturers, setLecturers] = useState<Array<{ id: number; full_name: string }>>([]);
  const [departments, setDepartments] = useState<Array<{ id: number; name: string }>>([]);
  const [rooms, setRooms] = useState<Array<{ id: number; name: string; capacity: number }>>([]);
  const [subjects, setSubjects] = useState<Array<{ id: number; code: string; title: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Forms: multi-select registration / bulk registration.
  // The picker is a checkbox list: several students can be picked at
  // once and registered together (POST /registrations/bulk with an
  // explicit student_ids list). The old single <select> only allowed
  // one student at a time (user request 2026-11-30).
  const [regSelected, setRegSelected] = useState<string[]>([]);
  // Fees-due warnings for the picked students (warn, do NOT block):
  // standard practice withholds the admit card until fees are cleared,
  // but Alfalah's exact policy is unconfirmed. One entry per picked
  // student with an outstanding balance; empty = none. GET
  // /api/fees/student/:id admits only super_admin / exam_officer /
  // finance, so a lecturer gets a 403 here and simply sees no
  // warning, never an error banner.
  const [regDues, setRegDues] = useState<Array<{ name: string; outstanding: number; lines: Array<{ fee_type_name: string; balance: number }> }>>([]);
  useEffect(() => {
    setRegDues([]);
    if (!regSelected.length) return;
    let cancelled = false;
    (async () => {
      const out: typeof regDues = [];
      await Promise.all(regSelected.map(async (id) => {
        const s = students.find((x) => x.id === id);
        try {
          const { data } = await feesApi.byStudent(id);
          const outstanding = Number(data.data.totals?.outstanding ?? 0);
          if (outstanding <= 0) return;
          const lines = (data.data.fees ?? []).filter((f) => Number(f.balance) > 0)
            .map((f) => ({ fee_type_name: f.fee_type_name, balance: Number(f.balance) }));
          out.push({ name: s ? `${s.fullName} (${s.studentNo})` : id, outstanding, lines });
        } catch { /* no warning for this student */ }
      }));
      if (!cancelled) setRegDues(out);
    })();
    return () => { cancelled = true; };
  }, [regSelected, students]);
  const [bulkDept, setBulkDept] = useState('');
  // Cohort defaults (user decision 2026-11-30): Admission year defaults
  // to the current year and Semester to 1 when the page loads; both
  // stay editable by hand.
  const [bulkYear, setBulkYear] = useState(String(new Date().getFullYear()));
  const [bulkSemester, setBulkSemester] = useState('1');
  // Forms: invigilator / seating / incident for the chosen schedule.
  const [invLecturerId, setInvLecturerId] = useState('');
  // Form: schedule a subject in the chosen examination (POST
  // /api/exams/:id/schedules). No page offered this before — the
  // Timetable page told staff to "add schedules on the Examinations
  // page", but Exams.tsx has no schedule form either.
  const [schedSubjectId, setSchedSubjectId] = useState('');
  const [schedDate, setSchedDate] = useState('');
  const [schedStart, setSchedStart] = useState('');
  const [schedEnd, setSchedEnd] = useState('');
  const [seatStudentId, setSeatStudentId] = useState('');
  const [seatNumber, setSeatNumber] = useState('');
  const [seatRoomId, setSeatRoomId] = useState('');
  const [incidentType, setIncidentType] = useState('misconduct');
  const [incidentStudentId, setIncidentStudentId] = useState('');
  const [incidentDescription, setIncidentDescription] = useState('');

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        // The auxiliary lists are role-restricted on the backend
        // (GET /lecturers admits super_admin / exam_officer /
        // department_head only; GET /students and GET /subjects do not
        // admit the Examination Controller), so a 403 on any one of
        // them must not kill the whole page load — a lecturer used to
        // get a blank page with an error here because the lecturers
        // fetch 403'd. Each list degrades to empty on failure; the
        // forms that need it stay disabled/empty instead.
        const [ex, st, le, de, ro, su] = await Promise.all([
          examsApi.list({ limit: 500 }),
          studentsApi.list({ limit: 500 }).catch(() => null),
          lecturersApi.list({ limit: 500 }).catch(() => null),
          departmentsApi.list(),
          attendanceApi.rooms(),
          subjectsApi.list({ limit: 500 }).catch(() => null),
        ]);
        setExams(ex.data.data as unknown as ExamRow[]);
        // The backend returns snake_case student rows (pg); map them the
        // same way Students.tsx / Fines.tsx do, or the picker shows "()".
        setStudents(st
          ? (st.data.data as unknown as Array<Record<string, unknown>>).map((r) => ({
              id: String(r.id),
              studentNo: String(r.student_id ?? ''),
              fullName: String(r.full_name ?? ''),
            }))
          : []);
        setLecturers(le ? (le.data.data as unknown as Array<{ id: number; full_name: string }>) : []);
        setDepartments(de.data.data as unknown as Array<{ id: number; name: string }>);
        setRooms(ro.data.data as unknown as Array<{ id: number; name: string; capacity: number }>);
        setSubjects(su ? (su.data.data as unknown as Array<{ id: number; code: string; title: string }>) : []);
        setError(null);
      } catch (err) {
        setError(apiErrorMessage(err));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const loadRegistrations = async (id: string) => {
    const rows = await apiFetch<RegistrationRow[]>(`/exams/${id}/registrations?limit=100`);
    setRegistrations(rows);
  };

  const loadExam = async (id: string) => {
    setExamId(id);
    setExam(null);
    setRegistrations([]);
    setScheduleId('');
    setInvigilators([]);
    setSeating([]);
    setIncidents([]);
    if (!id) return;
    try {
      const { data } = await examsApi.get(id);
      const row = data.data as unknown as ExamRow;
      // GET /api/exams/:id joins room_allocations, so a session with
      // several allocated rooms comes back once per room — dedupe by
      // schedule id (first row wins) or the session picker shows the
      // same session several times.
      if (row.schedules) {
        const seen = new Set<number>();
        row.schedules = row.schedules.filter((s) => {
          if (seen.has(s.id)) return false;
          seen.add(s.id);
          return true;
        });
      }
      setExam(row);
      await loadRegistrations(id);
      setError(null);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  };

  const loadScheduleData = async (id: string) => {
    setScheduleId(id);
    if (!id) {
      setInvigilators([]);
      setSeating([]);
      setIncidents([]);
      return;
    }
    try {
      // Load the three lists independently: a 403 on one (e.g. the
      // Examination Controller is not in the GET-incidents staff list,
      // backend/src/routes/exams.js, so incidents refuse them unless
      // they are the assigned invigilator) used to fail the whole
      // Promise.all and wipe the invigilator and seating lists too.
      // Each list now degrades on its own; the first failure is still
      // shown, but the lists that loaded stay on screen.
      const results = await Promise.allSettled([
        apiFetch<InvigilatorRow[]>(`/exams/schedules/${id}/invigilators`),
        apiFetch<SeatRow[]>(`/exams/schedules/${id}/seating`),
        apiFetch<IncidentRow[]>(`/exams/schedules/${id}/incidents`),
      ]);
      const [invResult, seatsResult, incResult] = results;
      setInvigilators(invResult.status === 'fulfilled' ? invResult.value : []);
      setSeating(seatsResult.status === 'fulfilled' ? seatsResult.value : []);
      setIncidents(incResult.status === 'fulfilled' ? incResult.value : []);
      const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
      setError(failed ? apiErrorMessage(failed.reason) : null);
    } catch (err) {
      // Clear the previous session's lists: without this, a failed
      // load (e.g. 403 for a session the user may not see) left the
      // previous session's invigilators, seats and incidents on
      // screen under the new session's heading.
      setInvigilators([]);
      setSeating([]);
      setIncidents([]);
      setError(apiErrorMessage(err));
    }
  };

  const run = async (fn: () => Promise<string>, after?: () => Promise<void>) => {
    setError(null);
    setNotice(null);
    try {
      setNotice(await fn());
      if (after) await after();
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  };

  const schedules = exam?.schedules ?? [];
  const schedule = schedules.find((s) => String(s.id) === scheduleId) ?? null;
  const registeredStudents = registrations.filter((r) => r.status === 'registered');
  const unseatedStudents = registeredStudents.filter(
    (r) => !seating.some((s) => s.student_id === r.student_id),
  );

  if (!canManage) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold">Exam Management</h1>
        <p className="text-sm text-slate-500">Exam registration, invigilators, seating and incidents are for examination staff and lecturers.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Exam Management</h1>
        <p className="text-sm text-slate-500">
          Register students for an examination, assign invigilators and seats per session, and file incident reports. Registration is staff-only — students cannot register themselves.
        </p>
      </div>

      {error && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
      {notice && <div role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{notice}</div>}

      <div className="rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
        <label className="text-sm font-medium">Examination
          <select
            value={examId}
            onChange={(e) => loadExam(e.target.value)}
            className="mt-1 block w-80 max-w-full rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900"
          >
            <option value="">Choose an examination…</option>
            {exams.map((e) => (
              <option key={e.id} value={e.id}>{e.title}</option>
            ))}
          </select>
        </label>
        {loading && <p className="mt-2 text-sm text-slate-500">Loading…</p>}
      </div>

      {exam && (
        <>
          {/* ---- Registration ---- */}
          <section className="rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
            <h2 className="font-bold">Registration — {exam.title}</h2>
            <p className="text-sm text-slate-500">
              Only active students enrolled in a subject scheduled in this exam can be registered. Students whose other exams overlap this one are refused or skipped.
              Eligibility: at least 75% attendance in each subject — a student below 75% is skipped, with the subject and percentage shown.
              Unpaid fees do not block registration, but the admit card is normally withheld until fees are cleared — check the dues warning under the student picker.
              {!canFile && ' As Examination Controller you can view registrations and cancel them, but registering students is for the Examination Officer and lecturers.'}
            </p>
            {canFile && (
            <div className="mt-3">
              <p className="text-sm font-medium">Register students — tick as many as you need, then register them together</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  onClick={() => setRegSelected(students.map((s) => s.id))}
                  className="rounded-lg border px-3 py-1 text-sm dark:border-slate-600"
                >
                  Select all ({students.length})
                </button>
                <button
                  onClick={() => setRegSelected([])}
                  disabled={!regSelected.length}
                  className="rounded-lg border px-3 py-1 text-sm disabled:opacity-50 dark:border-slate-600"
                >
                  Clear
                </button>
                <span className="text-sm text-slate-500">{regSelected.length} selected</span>
              </div>
              {students.length === 0 ? (
                <p className="mt-2 text-sm text-slate-500">No students are enrolled in a subject scheduled in this exam yet, so there is nobody to register.</p>
              ) : (
                <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border dark:border-slate-600">
                  {students.map((s) => (
                    <label key={s.id} className="flex cursor-pointer items-center gap-2 border-b px-3 py-2 text-sm last:border-b-0 dark:border-slate-700">
                      <input
                        type="checkbox"
                        checked={regSelected.includes(s.id)}
                        onChange={(e) => setRegSelected((prev) => (e.target.checked ? [...prev, s.id] : prev.filter((x) => x !== s.id)))}
                      />
                      {s.fullName} ({s.studentNo})
                    </label>
                  ))}
                </div>
              )}
              <button
                disabled={!regSelected.length}
                onClick={() => run(
                  async () => {
                    const r = await apiFetch<BulkResult>(`/exams/${examId}/registrations/bulk`, {
                      method: 'POST',
                      body: JSON.stringify({ student_ids: regSelected.map(Number) }),
                    });
                    const attendancePart = (r.skipped_attendance ?? 0) > 0
                      ? `, ${r.skipped_attendance} skipped (below 75% attendance): ${(r.attendance_blocked ?? []).map((b) => `${b.full_name} (${b.student_no}) — ${b.subject_code} ${b.percentage}%`).join('; ')}`
                      : '';
                    return `Registration done: ${r.registered} registered, ${r.already_registered} already registered, ${r.skipped_conflict} skipped (overlapping exam)${attendancePart}, of ${r.total_candidates} eligible.`;
                  },
                  async () => { setRegSelected([]); await loadRegistrations(examId); },
                )}
                className="mt-2 rounded-lg bg-navy-900 px-3 py-2 text-sm text-white disabled:opacity-50"
              >
                Register selected ({regSelected.length})
              </button>
            </div>
            )}
            {regDues.length > 0 && (
              <div role="alert" className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
                {regDues.map((d) => (
                  <p key={d.name}>
                    <span className="font-semibold">{d.name} — fees due: {formatAfn(d.outstanding)}</span>
                    {' '}({d.lines.map((l) => `${l.fee_type_name} ${formatAfn(l.balance)}`).join('; ')}) — this student&apos;s
                    admit card is normally withheld until fees are cleared. Registration is not blocked.
                  </p>
                ))}
              </div>
            )}
            {canFile && (
            <div className="mt-3 flex flex-wrap items-end gap-3 border-t pt-3 dark:border-slate-700">
              <label className="text-sm font-medium">Department
                <select value={bulkDept} onChange={(e) => setBulkDept(e.target.value)} className="mt-1 block rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900">
                  <option value="">Any</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </label>
              <label className="text-sm font-medium">Admission year
                <input value={bulkYear} onChange={(e) => setBulkYear(e.target.value)} placeholder="e.g. 2026" inputMode="numeric" className="mt-1 block w-28 rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900" />
              </label>
              <label className="text-sm font-medium">Semester
                <input value={bulkSemester} onChange={(e) => setBulkSemester(e.target.value)} placeholder="e.g. 1" inputMode="numeric" className="mt-1 block w-20 rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900" />
              </label>
              <button
                disabled={!bulkDept && !bulkYear.trim() && !bulkSemester.trim()}
                onClick={() => run(
                  async () => {
                    // Validate here, matching the backend's ranges, so a
                    // typo ("abc", year 1999, semester 9) gets a plain
                    // message instead of a bare server 400.
                    const payload: Record<string, number> = {};
                    if (bulkDept) payload.department_id = Number(bulkDept);
                    if (bulkYear.trim()) {
                      const y = Number(bulkYear);
                      if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new Error('Admission year must be a year between 2000 and 2100.');
                      payload.admission_year = y;
                    }
                    if (bulkSemester.trim()) {
                      const s = Number(bulkSemester);
                      if (!Number.isInteger(s) || s < 1 || s > 8) throw new Error('Semester must be a number between 1 and 8.');
                      payload.current_semester = s;
                    }
                    if (!Object.keys(payload).length) throw new Error('Choose a department, an admission year or a semester to register a cohort.');
                    const r = await apiFetch<BulkResult>(`/exams/${examId}/registrations/bulk`, {
                      method: 'POST', body: JSON.stringify(payload),
                    });
                    const attendancePart = (r.skipped_attendance ?? 0) > 0
                      ? `, ${r.skipped_attendance} skipped (below 75% attendance): ${(r.attendance_blocked ?? []).map((b) => `${b.full_name} (${b.student_no}) — ${b.subject_code} ${b.percentage}%`).join('; ')}`
                      : '';
                    return `Bulk registration done: ${r.registered} registered, ${r.already_registered} already registered, ${r.skipped_conflict} skipped (overlapping exam)${attendancePart}, of ${r.total_candidates} eligible.`;
                  },
                  async () => loadRegistrations(examId),
                )}
                className="rounded-lg bg-navy-900 px-3 py-2 text-sm text-white disabled:opacity-50"
              >
                Register cohort
              </button>
            </div>
            )}
            {registrations.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">No students registered for this examination yet.</p>
            ) : (
              <table className="mt-3 w-full min-w-[520px] text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-900">
                  <tr><th className="px-4 py-3">Student</th><th className="px-4 py-3">Department</th><th className="px-4 py-3">Status</th><th className="px-4 py-3"> </th></tr>
                </thead>
                <tbody>
                  {registrations.map((r) => (
                    <tr key={r.id} className="border-t">
                      <td className="px-4 py-3">{r.full_name} ({r.student_no})</td>
                      <td className="px-4 py-3">{r.department_name}</td>
                      <td className="px-4 py-3">{r.status}</td>
                      <td className="px-4 py-3 text-right">
                        {r.status === 'registered' && isStaff && (
                          <button
                            onClick={() => run(
                              async () => {
                                await apiFetch(`/exams/${examId}/registrations/${r.student_id}`, { method: 'DELETE' });
                                return 'Registration cancelled.';
                              },
                              async () => loadRegistrations(examId),
                            )}
                            className="rounded-lg border px-2 py-1 text-xs"
                          >
                            Cancel
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          {/* ---- Per-schedule work ---- */}
          <section className="rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
            <h2 className="font-bold">Session detail</h2>
            <label className="mt-2 block text-sm font-medium">Scheduled subject
              <select
                value={scheduleId}
                onChange={(e) => loadScheduleData(e.target.value)}
                className="mt-1 block w-96 max-w-full rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900"
              >
                <option value="">Choose a scheduled subject…</option>
                {schedules.map((s) => (
                  <option key={s.id} value={s.id}>
                    {fmtDate(s.exam_date)} {fmtTime(s.start_time)}–{fmtTime(s.end_time)} · {s.subject_code} — {s.subject_title}
                  </option>
                ))}
              </select>
            </label>
            {schedules.length === 0 && (
              <p className="mt-2 text-sm text-slate-500">No subjects scheduled for this examination yet{canFile ? ' — schedule the first one below.' : '.'}</p>
            )}
            {canFile && (
              <div className="mt-3 flex flex-wrap items-end gap-3 border-t pt-3 dark:border-slate-700">
                <label className="text-sm font-medium">Schedule a subject
                  <select value={schedSubjectId} onChange={(e) => setSchedSubjectId(e.target.value)} className="mt-1 block w-72 max-w-full rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900">
                    <option value="">Choose a subject…</option>
                    {subjects.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.title}</option>)}
                  </select>
                </label>
                <label className="text-sm font-medium">Date
                  <input type="date" value={schedDate} onChange={(e) => setSchedDate(e.target.value)} className="mt-1 block rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900" />
                </label>
                <label className="text-sm font-medium">Start
                  <input type="time" value={schedStart} onChange={(e) => setSchedStart(e.target.value)} className="mt-1 block rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900" />
                </label>
                <label className="text-sm font-medium">End
                  <input type="time" value={schedEnd} onChange={(e) => setSchedEnd(e.target.value)} className="mt-1 block rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900" />
                </label>
                <button
                  disabled={!schedSubjectId || !schedDate || !schedStart || !schedEnd}
                  onClick={() => run(
                    async () => {
                      if (schedEnd <= schedStart) throw new Error('End time must be after the start time.');
                      await apiFetch(`/exams/${examId}/schedules`, {
                        method: 'POST',
                        body: JSON.stringify({ subject_id: Number(schedSubjectId), exam_date: schedDate, start_time: schedStart, end_time: schedEnd }),
                      });
                      return 'Subject scheduled.';
                    },
                    async () => { setSchedSubjectId(''); setSchedDate(''); setSchedStart(''); setSchedEnd(''); await loadExam(examId); },
                  )}
                  className="rounded-lg bg-navy-900 px-3 py-2 text-sm text-white disabled:opacity-50"
                >
                  Schedule subject
                </button>
              </div>
            )}
            {subjects.length === 0 && canFile && (
              <p className="mt-2 text-sm text-slate-500">No subjects available to schedule (lecturers see only their own assigned subjects).</p>
            )}
            {schedule && (
              <p className="mt-2 text-sm text-slate-500">
                Room: {schedule.room_name ?? 'TBA'} · Invigilator (room allocation): {schedule.invigilator ?? '—'}
              </p>
            )}
          </section>

          {schedule && (
            <>
              {/* ---- Invigilators ---- */}
              <section className="rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
                <h2 className="font-bold">Invigilators — {schedule.subject_code}</h2>
                <p className="text-sm text-slate-500">Assigning an invigilator who already has an overlapping session is refused.</p>
                {isStaff && (
                  <div className="mt-3 flex flex-wrap items-end gap-3">
                    <label className="text-sm font-medium">Assign lecturer as invigilator
                      <select value={invLecturerId} onChange={(e) => setInvLecturerId(e.target.value)} className="mt-1 block w-72 max-w-full rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900">
                        <option value="">Choose a lecturer…</option>
                        {lecturers.map((l) => <option key={l.id} value={l.id}>{l.full_name}</option>)}
                      </select>
                    </label>
                    <button
                      disabled={!invLecturerId}
                      onClick={() => run(
                        async () => {
                          await apiFetch(`/exams/schedules/${scheduleId}/invigilators`, {
                            method: 'POST',
                            body: JSON.stringify({ lecturer_id: Number(invLecturerId) }),
                          });
                          return 'Invigilator assigned.';
                        },
                        async () => { setInvLecturerId(''); await loadScheduleData(scheduleId); },
                      )}
                      className="rounded-lg bg-navy-900 px-3 py-2 text-sm text-white disabled:opacity-50"
                    >
                      Assign
                    </button>
                    {lecturers.length === 0 && (
                      <p className="text-sm text-slate-500">No lecturers available to assign — the lecturers list could not be loaded for your role.</p>
                    )}
                  </div>
                )}
                {invigilators.length === 0 ? (
                  <p className="mt-3 text-sm text-slate-500">No invigilators assigned to this session yet (beyond any room-allocation invigilator shown above).</p>
                ) : (
                  <ul className="mt-3 space-y-2 text-sm">
                    {invigilators.map((v) => (
                      <li key={v.id} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
                        <span>{v.lecturer_name ?? v.user_name ?? '—'}{v.employee_id ? ` (${v.employee_id})` : ''}{v.user_email ? ` · ${v.user_email}` : ''}</span>
                        {isStaff && (
                          <button
                            onClick={() => run(
                              async () => {
                                await apiFetch(`/exams/schedules/${scheduleId}/invigilators/${v.id}`, { method: 'DELETE' });
                                return 'Invigilator assignment removed.';
                              },
                              async () => loadScheduleData(scheduleId),
                            )}
                            className="rounded-lg border px-2 py-1 text-xs"
                          >
                            Remove
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* ---- Seating ---- */}
              <section className="rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
                <h2 className="font-bold">Seating plan — {schedule.subject_code}</h2>
                <p className="text-sm text-slate-500">One seat per registered student, unique per session, within the allocated seat capacity. Only a room allocated to this session is accepted — picking any other room will be refused by the server.</p>
                {canFile && (
                <div className="mt-3 flex flex-wrap items-end gap-3">
                  <label className="text-sm font-medium">Student (registered)
                    <select value={seatStudentId} onChange={(e) => setSeatStudentId(e.target.value)} className="mt-1 block w-64 max-w-full rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900">
                      <option value="">Choose a student…</option>
                      {registeredStudents.map((s) => <option key={s.student_id} value={s.student_id}>{s.full_name} ({s.student_no})</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Seat number
                    <input value={seatNumber} onChange={(e) => setSeatNumber(e.target.value)} placeholder="e.g. A-12" className="mt-1 block w-28 rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900" />
                  </label>
                  <label className="text-sm font-medium">Room
                    <select value={seatRoomId} onChange={(e) => setSeatRoomId(e.target.value)} className="mt-1 block rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900">
                      <option value="">—</option>
                      {rooms.map((r) => <option key={r.id} value={r.id}>{r.name} (cap. {r.capacity})</option>)}
                    </select>
                  </label>
                  <button
                    disabled={!seatStudentId || !seatNumber.trim()}
                    onClick={() => run(
                      async () => {
                        await apiFetch(`/exams/schedules/${scheduleId}/seating`, {
                          method: 'POST',
                          body: JSON.stringify({ assignments: [{ student_id: Number(seatStudentId), seat_number: seatNumber.trim(), ...(seatRoomId ? { room_id: Number(seatRoomId) } : {}) }] }),
                        });
                        return `Seat ${seatNumber.trim()} assigned.`;
                      },
                      async () => { setSeatStudentId(''); setSeatNumber(''); setSeatRoomId(''); await loadScheduleData(scheduleId); },
                    )}
                    className="rounded-lg bg-navy-900 px-3 py-2 text-sm text-white disabled:opacity-50"
                  >
                    Assign seat
                  </button>
                </div>
                )}
                {canFile && (
                <div className="mt-3 flex flex-wrap items-center gap-3 border-t pt-3 dark:border-slate-700">
                  <button
                    disabled={unseatedStudents.length === 0}
                    onClick={() => run(
                      async () => {
                        // Auto-assign: fill seats sequentially (1, 2, 3…)
                        // for registered students with no seat yet, in
                        // student-number order, skipping seat numbers
                        // already taken. Uses the existing bulk seating
                        // endpoint, so the server still enforces
                        // registered-only, unique seats and total
                        // allocated capacity. Rooms are left blank —
                        // the server only accepts a room allocated to
                        // this session, and this page has no per-session
                        // allocation list to pick from.
                        const taken = new Set(seating.map((s) => s.seat_number));
                        let next = 1;
                        const assignments = unseatedStudents
                          .slice()
                          .sort((a, b) => a.student_no.localeCompare(b.student_no))
                          .map((s) => {
                            while (taken.has(String(next))) next += 1;
                            const seat = String(next);
                            taken.add(seat);
                            next += 1;
                            return { student_id: s.student_id, seat_number: seat };
                          });
                        await apiFetch(`/exams/schedules/${scheduleId}/seating`, {
                          method: 'POST',
                          body: JSON.stringify({ assignments }),
                        });
                        return `${assignments.length} seat${assignments.length === 1 ? '' : 's'} auto-assigned (numbers ${assignments[0]?.seat_number}–${assignments[assignments.length - 1]?.seat_number}).`;
                      },
                      async () => loadScheduleData(scheduleId),
                    )}
                    className="rounded-lg bg-navy-900 px-3 py-2 text-sm text-white disabled:opacity-50"
                  >
                    Auto-assign seats ({unseatedStudents.length} unseated)
                  </button>
                  <button
                    disabled={registeredStudents.length === 0}
                    onClick={() => {
                      const seatByStudent = new Map(seating.map((s) => [s.student_id, s.seat_number]));
                      const rows = registeredStudents
                        .map((r) => ({ seat: seatByStudent.get(r.student_id) ?? '—', studentNo: r.student_no, studentName: r.full_name }))
                        .sort((a, b) => (a.seat === '—' ? 1 : 0) - (b.seat === '—' ? 1 : 0)
                          || a.seat.localeCompare(b.seat, undefined, { numeric: true }) || a.studentName.localeCompare(b.studentName));
                      const blocked = printAttendanceSheet({
                        title: exam?.title ?? `Examination #${examId}`,
                        subject: `${schedule?.subject_code ?? ''} — ${schedule?.subject_title ?? ''}`,
                        date: schedule ? fmtDate(schedule.exam_date) : '',
                        time: schedule ? `${fmtTime(schedule.start_time)}–${fmtTime(schedule.end_time)}` : '',
                        room: schedule?.room_name ?? 'TBA',
                        invigilator: schedule?.invigilator ?? '—',
                        rows,
                      });
                      if (blocked) setError(blocked);
                    }}
                    className="rounded-lg border px-3 py-2 text-sm"
                  >
                    Print attendance sheet
                  </button>
                  <p className="text-xs text-slate-500">Auto-assign numbers seats in order and leaves the room blank; the sheet lists every registered student, seated first, with Present / Absent / Late boxes to tick on paper.</p>
                </div>
                )}
                {seating.length === 0 ? (
                  <p className="mt-3 text-sm text-slate-500">No seats assigned for this session yet.</p>
                ) : (
                  <table className="mt-3 w-full min-w-[520px] text-left text-sm">
                    <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-900">
                      <tr><th className="px-4 py-3">Seat</th><th className="px-4 py-3">Student</th><th className="px-4 py-3">Room</th><th className="px-4 py-3"> </th></tr>
                    </thead>
                    <tbody>
                      {seating.map((s) => (
                        <tr key={s.id} className="border-t">
                          <td className="px-4 py-3 font-medium">{s.seat_number}</td>
                          <td className="px-4 py-3">{s.student_name} ({s.student_no})</td>
                          <td className="px-4 py-3">{s.room_name ?? '—'}</td>
                          <td className="px-4 py-3 text-right">
                            {isStaff && (
                              <button
                                onClick={() => run(
                                  async () => {
                                    await apiFetch(`/exams/schedules/${scheduleId}/seating/${s.student_id}`, { method: 'DELETE' });
                                    return 'Seat assignment removed.';
                                  },
                                  async () => loadScheduleData(scheduleId),
                                )}
                                className="rounded-lg border px-2 py-1 text-xs"
                              >
                                Remove
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              {/* ---- Incidents ---- */}
              <section className="rounded-xl bg-white p-4 shadow-card dark:bg-slate-800">
                <h2 className="font-bold">Incident reports — {schedule.subject_code}</h2>
                {canFile && (
                <div className="mt-3 flex flex-wrap items-end gap-3">
                  <label className="text-sm font-medium">Type
                    <select value={incidentType} onChange={(e) => setIncidentType(e.target.value)} className="mt-1 block rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900">
                      <option value="misconduct">Misconduct</option>
                      <option value="absence">Absence</option>
                      <option value="other">Other</option>
                    </select>
                  </label>
                  <label className="text-sm font-medium">Student (optional)
                    <select value={incidentStudentId} onChange={(e) => setIncidentStudentId(e.target.value)} className="mt-1 block w-64 max-w-full rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900">
                      <option value="">—</option>
                      {registeredStudents.map((s) => <option key={s.student_id} value={s.student_id}>{s.full_name} ({s.student_no})</option>)}
                    </select>
                  </label>
                  <label className="grow text-sm font-medium">Description
                    <input value={incidentDescription} onChange={(e) => setIncidentDescription(e.target.value)} placeholder="What happened?" className="mt-1 block w-full rounded-lg border px-3 py-2 dark:border-slate-600 dark:bg-slate-900" />
                  </label>
                  <button
                    disabled={incidentDescription.trim().length < 3}
                    onClick={() => run(
                      async () => {
                        await apiFetch(`/exams/schedules/${scheduleId}/incidents`, {
                          method: 'POST',
                          body: JSON.stringify({
                            type: incidentType,
                            description: incidentDescription.trim(),
                            ...(incidentStudentId ? { student_id: Number(incidentStudentId) } : {}),
                          }),
                        });
                        return 'Incident report filed.';
                      },
                      async () => { setIncidentDescription(''); setIncidentStudentId(''); await loadScheduleData(scheduleId); },
                    )}
                    className="rounded-lg bg-navy-900 px-3 py-2 text-sm text-white disabled:opacity-50"
                  >
                    File report
                  </button>
                </div>
                )}
                {incidents.length === 0 ? (
                  <p className="mt-3 text-sm text-slate-500">No incident reports for this session.</p>
                ) : (
                  <ul className="mt-3 space-y-2 text-sm">
                    {incidents.map((i) => (
                      <li key={i.id} className="rounded-lg border px-3 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">{i.type}{i.student_name ? ` — ${i.student_name} (${i.student_no})` : ''}</span>
                          <span className="text-slate-500">{fmtDate(i.created_at)} · reported by {i.reported_by_name ?? '—'}</span>
                        </div>
                        <p className="mt-1 text-slate-600 dark:text-slate-300">{i.description}</p>
                        {isStaff && (
                          <label className="mt-2 block text-xs font-medium">Status
                            <select
                              value={i.status}
                              onChange={(e) => run(
                                async () => {
                                  await apiFetch(`/exams/schedules/${scheduleId}/incidents/${i.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ status: e.target.value }),
                                  });
                                  return 'Incident status updated.';
                                },
                                async () => loadScheduleData(scheduleId),
                              )}
                              className="ml-2 rounded-lg border px-2 py-1 dark:border-slate-600 dark:bg-slate-900"
                            >
                              <option value="open">Open</option>
                              <option value="under_review">Under review</option>
                              <option value="resolved">Resolved</option>
                            </select>
                          </label>
                        )}
                        {!isStaff && <p className="mt-1 text-xs text-slate-500">Status: {i.status}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
