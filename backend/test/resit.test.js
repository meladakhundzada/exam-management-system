// Tests for backend/src/utils/resit.js — the supplementary (resit) mark
// cap. Pure helpers, no database.
// Run with: node --test backend/test/resit.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { RESIT_PASS_CAP_PCT, isSupplementaryExamType, capObtainedMarks } = require('../src/utils/resit');

test('cap is the user-chosen pass mark: 50%', () => {
  assert.equal(RESIT_PASS_CAP_PCT, 50);
});

test('supplementary exam type detection', () => {
  assert.equal(isSupplementaryExamType('supplementary'), true);
  assert.equal(isSupplementaryExamType('midterm'), false);
  assert.equal(isSupplementaryExamType('final'), false);
  assert.equal(isSupplementaryExamType('quiz'), false);
  assert.equal(isSupplementaryExamType('entry'), false);
  assert.equal(isSupplementaryExamType(undefined), false);
});

test('supplementary 80/100 is capped to 50 (grade E)', () => {
  assert.equal(capObtainedMarks(80, 100, true), 50);
});

test('supplementary 40/100 stays 40 (still fails)', () => {
  assert.equal(capObtainedMarks(40, 100, true), 40);
});

test('supplementary exactly at the cap stays 50', () => {
  assert.equal(capObtainedMarks(50, 100, true), 50);
});

test('supplementary cap scales with the exam total (30/50 -> 25)', () => {
  assert.equal(capObtainedMarks(30, 50, true), 25);
  assert.equal(capObtainedMarks(20, 50, true), 20);
});

test('regular exam marks are untouched', () => {
  assert.equal(capObtainedMarks(80, 100, false), 80);
  assert.equal(capObtainedMarks(95, 100, false), 95);
  assert.equal(capObtainedMarks(45, 50, false), 45);
});

test('cap never raises a mark and tolerates bad input', () => {
  assert.equal(capObtainedMarks(0, 100, true), 0);
  assert.equal(capObtainedMarks(50, 0, true), 50);
});
