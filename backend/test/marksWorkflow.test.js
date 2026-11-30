// Tests for backend/src/utils/marksWorkflow.js — the mark status state
// machine (draft → submitted → hod_verified → approved). Pure helpers,
// no database.
// Run with: node --test backend/test/marksWorkflow.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  canSubmit,
  canVerify,
  canApprove,
  canReject,
  isLockedForEntry,
  canVerifyDepartment,
} = require('../src/utils/marksWorkflow');

test('submit: only drafts can be submitted', () => {
  assert.equal(canSubmit('draft'), true);
  assert.equal(canSubmit('submitted'), false);
  assert.equal(canSubmit('hod_verified'), false);
  assert.equal(canSubmit('approved'), false);
  assert.equal(canSubmit('rejected'), false);
});

test('verify: only submitted marks can be verified by the Department Head', () => {
  assert.equal(canVerify('submitted'), true);
  assert.equal(canVerify('draft'), false);
  assert.equal(canVerify('hod_verified'), false);
  assert.equal(canVerify('approved'), false);
  assert.equal(canVerify('rejected'), false);
});

test('approve: only HoD-verified marks can be approved — approve-before-verify is refused', () => {
  assert.equal(canApprove('hod_verified'), true);
  assert.equal(canApprove('submitted'), false);
  assert.equal(canApprove('draft'), false);
  assert.equal(canApprove('approved'), false);
  assert.equal(canApprove('rejected'), false);
});

test('reject: submitted or HoD-verified marks can be sent back', () => {
  assert.equal(canReject('submitted'), true);
  assert.equal(canReject('hod_verified'), true);
  assert.equal(canReject('draft'), false);
  assert.equal(canReject('approved'), false);
  assert.equal(canReject('rejected'), false);
});

test('entry lock: submitted, HoD-verified and approved marks cannot be re-entered', () => {
  assert.equal(isLockedForEntry('submitted'), true);
  assert.equal(isLockedForEntry('hod_verified'), true);
  assert.equal(isLockedForEntry('approved'), true);
  assert.equal(isLockedForEntry('draft'), false);
  assert.equal(isLockedForEntry('rejected'), false);
});

test('verify scoping: a head can verify only their own department', () => {
  assert.equal(canVerifyDepartment(3, 3), true);
  assert.equal(canVerifyDepartment(3, 4), false);
  assert.equal(canVerifyDepartment('3', 3), true);
  // A head with no linked department verifies nothing.
  assert.equal(canVerifyDepartment(null, 3), false);
  assert.equal(canVerifyDepartment(undefined, 3), false);
  assert.equal(canVerifyDepartment(3, null), false);
});
