// toISODate — the 'Wed Dec 02' bug (live 2026-11-30): pg returns DATE
// columns as JS Date objects, and String(date).slice(0, 10) gives
// 'Wed Dec 02', which Postgres rejects as a date. toISODate must always
// return a real 'YYYY-MM-DD' string.
const test = require('node:test');
const assert = require('node:assert/strict');
const { toISODate } = require('../src/utils/dates');

test('Date object at UTC midnight -> YYYY-MM-DD', () => {
  assert.equal(toISODate(new Date('2026-12-02T00:00:00.000Z')), '2026-12-02');
});

test('plain YYYY-MM-DD string passes through', () => {
  assert.equal(toISODate('2026-12-02'), '2026-12-02');
});

test('ISO datetime string -> date part only', () => {
  assert.equal(toISODate('2026-12-02T00:00:00.000Z'), '2026-12-02');
});

test('the exact live failure: String(Date).slice(0,10) input -> YYYY-MM-DD', () => {
  // This is what the old code produced and Postgres rejected.
  const broken = String(new Date('2026-12-02T00:00:00.000Z')).slice(0, 10);
  assert.equal(broken, 'Wed Dec 02');
  assert.equal(toISODate(new Date('2026-12-02T00:00:00.000Z')), '2026-12-02');
});

test('a Date-string like "Wed Dec 02 2026 ..." parses back to the date', () => {
  assert.equal(toISODate('Wed Dec 02 2026 00:00:00 GMT+0000 (Coordinated Universal Time)'), '2026-12-02');
});

test('null and undefined pass through unchanged', () => {
  assert.equal(toISODate(null), null);
  assert.equal(toISODate(undefined), undefined);
});
