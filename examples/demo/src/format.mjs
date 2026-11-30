// Dates are formatted in UTC; see docs/raw/decisions/2026-01-15-utc-dates.md.
export function formatDay(date) {
  return date.toISOString().slice(0, 10);
}
