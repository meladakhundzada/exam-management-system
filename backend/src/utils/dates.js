// Date helpers — one place that turns a database date into 'YYYY-MM-DD'.
//
// Why this exists (bug found live 2026-11-30): node-postgres returns
// Postgres DATE columns as JS Date objects at midnight UTC. So
// String(date).slice(0, 10) gives 'Wed Dec 02' — and when that string is
// then passed back to Postgres as a DATE parameter, Postgres rejects it
// with: invalid input syntax for type date: "Wed Dec 02". That broke
// invigilator assignment (and room allocation, schedule edits and the
// registration overlap check, which use the same pattern).
// toISODate() always returns a real 'YYYY-MM-DD' string, whatever shape
// the value arrives in.
function toISODate(value) {
  if (value == null) return value;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return String(value);
    return value.toISOString().slice(0, 10);
  }
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return s;
}

module.exports = { toISODate };
