// Tests for backend/src/utils/attendance.js — the 75% class-attendance
// eligibility rule. Pure helpers, no database.
// Run with: node --test backend/test/attendance.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { MIN_ATTENDANCE_PCT, attendancePct, isEligible } = require('../src/utils/attendance');

test('threshold is the user-chosen 75%', () => {
  assert.equal(MIN_ATTENDANCE_PCT, 75);
});

test('isEligible: exactly 75% passes (3/4)', () => {
  assert.equal(isEligible(3, 4), true);
});

test('isEligible: below 75% fails (2/3 = 66.7%)', () => {
  assert.equal(isEligible(2, 3), false);
});

test('isEligible: 100% and above the threshold pass', () => {
  assert.equal(isEligible(4, 4), true);
  assert.equal(isEligible(7, 8), true); // 87.5%
  assert.equal(isEligible(19, 20), true); // 95%
});

test('isEligible: just below the boundary fails (14/19 = 73.7%, 29/40 = 72.5%)', () => {
  assert.equal(isEligible(14, 19), false);
  assert.equal(isEligible(29, 40), false);
  assert.equal(isEligible(30, 40), true); // exactly 75% again
});

test('isEligible: no sessions held yet (0/0) = eligible, not blocked', () => {
  assert.equal(isEligible(0, 0), true);
  assert.equal(isEligible(0, -1), true);
});

test('isEligible: a student with no present marks fails once sessions exist', () => {
  assert.equal(isEligible(0, 5), false);
});

test('isEligible: integer-exact comparison — no float rounding on the boundary', () => {
  // 3/4 is exactly 75%; a float comparison of 0.75 could in principle
  // wobble, the integer form (3*100 >= 75*4) cannot.
  assert.equal(isEligible(3, 4, 75), true);
  assert.equal(isEligible(2, 4, 75), false);
});

test('attendancePct: 3/4 = 75, 2/3 = 66.7, 1/3 = 33.3', () => {
  assert.equal(attendancePct(3, 4), 75);
  assert.equal(attendancePct(2, 3), 66.7);
  assert.equal(attendancePct(1, 3), 33.3);
});

test('attendancePct: no data yet returns null (not 0%)', () => {
  assert.equal(attendancePct(0, 0), null);
  assert.equal(attendancePct(0, -2), null);
});

test('attendancePct: full attendance is 100', () => {
  assert.equal(attendancePct(5, 5), 100);
});
