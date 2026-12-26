const DAY_MS = 86_400_000;

export function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

export function validDay(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && isoDay(date) === value;
}

export function shift(day, count) {
  return isoDay(new Date(Date.parse(day + 'T00:00:00Z') + count * DAY_MS));
}

export function monthStart(day, offset = 0) {
  const date = new Date(day.slice(0, 7) + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + offset);
  return isoDay(date);
}

export function cutoff(today, env) {
  // Keep at least two completed months for month-end reporting and catch-up.
  const n = Number(env.HISTORY_MONTHS);
  if (!Number.isInteger(n) || n < 2 || n > 12) throw new Error('Invalid history window');
  return monthStart(today, -n);
}

export function validWindow(from, to, today, env) {
  return validDay(from) && validDay(to) && from <= to && to <= today &&
    from >= cutoff(today, env) && validDay(env.START_DAY) && from >= env.START_DAY;
}
