// Mark status state machine — single source of truth for the transitions.
// Flow (Department Head verification added 2026-11-30, user's decision):
//   draft → submitted → hod_verified → approved
//   submitted / hod_verified → rejected (back to draft, via reject)
// An approved mark never moves again through these transitions: it changes
// only through the correction flow. These pure helpers are used by the
// routes in routes/marks.js and tested in test/marksWorkflow.test.js.
const MARK_STATUSES = ['draft', 'submitted', 'hod_verified', 'approved', 'rejected'];

function canSubmit(status) {
  return status === 'draft';
}

function canVerify(status) {
  return status === 'submitted';
}

function canApprove(status) {
  return status === 'hod_verified';
}

function canReject(status) {
  return status === 'submitted' || status === 'hod_verified';
}

// A locked mark cannot be re-entered through the entry upserts
// (POST /api/marks, POST /api/marks/bulk): approved marks change only
// through corrections, submitted / hod_verified marks only after an
// officer rejects them back to draft.
function isLockedForEntry(status) {
  return status === 'submitted' || status === 'hod_verified' || status === 'approved';
}

// Department-head scoping for verification: the head's department (from
// their linked lecturers/students row) must match the subject's
// department. A head with no linked department (null) can verify nothing.
function canVerifyDepartment(headDepartmentId, subjectDepartmentId) {
  return headDepartmentId != null
    && subjectDepartmentId != null
    && Number(headDepartmentId) === Number(subjectDepartmentId);
}

module.exports = {
  MARK_STATUSES,
  canSubmit,
  canVerify,
  canApprove,
  canReject,
  isLockedForEntry,
  canVerifyDepartment,
};
