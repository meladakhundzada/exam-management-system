// Tests for backend/src/utils/fees.js — the admit-card fee block.
// Run with: node --test backend/test/fees.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { hasUnpaidFees, admitCardBlockedMessage } = require('../src/utils/fees');

test('admit card: no unpaid fees (0 due) is not blocked', () => {
  assert.equal(hasUnpaidFees(0), false);
  assert.equal(hasUnpaidFees(0.0), false);
  assert.equal(hasUnpaidFees('0'), false);
});

test('admit card: any unpaid amount blocks the card', () => {
  assert.equal(hasUnpaidFees(1), true);
  assert.equal(hasUnpaidFees(5000), true);
  assert.equal(hasUnpaidFees(0.01), true);
});

test('admit card: blocked message names the amount', () => {
  const msg = admitCardBlockedMessage(5000);
  assert.match(msg, /5,000/);
  assert.match(msg, /blocked/);
  assert.match(msg, /Finance Office/);
});
