// Fee helpers shared by the admit-card flow.
// Admit-card fee block (user's decision, 2026-11-30): an admit card is
// issued only when the student has no unpaid fees. Exactly 0 due passes;
// any amount above 0 blocks the card until dues are cleared.
function hasUnpaidFees(due) {
  return Number(due) > 0;
}

function admitCardBlockedMessage(due) {
  return `Admit card is blocked: ${Number(due).toLocaleString()} AFN in unpaid fees. Please clear your dues at the Finance Office.`;
}

module.exports = { hasUnpaidFees, admitCardBlockedMessage };
