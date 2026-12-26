import { mkdirSync, writeFileSync } from 'node:fs';
import { isoDay, shift, validDay } from '../src/calendar.js';
import { MIN_GROUP } from '../src/reports.js';

const origin = new URL(process.env.REPORT_ORIGIN);
if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search ||
    origin.hash || origin.pathname !== '/') throw new Error('Set a plain public HTTPS origin.');
const today = isoDay(new Date());
const day = process.env.REPORT_DAY || shift(today, -1);
if (!validDay(day) || day >= today) throw new Error('Choose a closed UTC day.');
const check = value => { if (!value) throw new Error('Unexpected report shape. Publication stopped.'); };
const count = n => n === null || (Number.isSafeInteger(n) && n >= MIN_GROUP);
const dimension = {
  countries: /^[A-Z]{2}$/,
  platforms: /^(android|macos|linux|windows)$/,
  versions: /^\d{1,4}\.\d{1,4}\.\d{1,4}(-(beta|alpha|rc)\.\d{1,4})?$/
};

// Rebuild every object from a fixed field list. A server schema change
// must never automatically publish extra fields in a GitHub release.
function summary(data) {
  const { from, to, active, new: fresh } = data;
  check(validDay(from) && to === day && from <= to && count(active) && count(fresh));
  const result = { from, to, active, new: fresh };
  for (const [key, rule] of Object.entries(dimension)) {
    check(Array.isArray(data[key]) && data[key].length <= 13);
    result[key] = data[key].map(({ name, count: n }) => {
      check(typeof name === 'string' && (name === 'Other' || rule.test(name)) && count(n) && n !== null);
      return { name, count: n };
    });
    check(result[key].reduce((total, row) => total + row.count, 0) === (active ?? 0));
  }
  return result;
}

async function save(period, type) {
  const response = await fetch(new URL('/v1/reports/' + period, origin), { redirect: 'error' });
  if (!response.ok) throw new Error('Report unavailable for ' + period + ', HTTP ' + response.status);
  const data = await response.json();
  const { schema, method, issued, revision, since, threshold } = data;
  check(schema === 1 && method === 'foreground-v1' && type === data.type && period === data.period &&
    typeof revision === 'string' && /^[a-f0-9]{40}$/.test(revision) && validDay(since) &&
    threshold === MIN_GROUP && new Date(issued).toISOString() === issued);
  const doc = { schema, method, issued, revision, since, threshold, type, period };
  if (type === 'daily') {
    const { active, new: fresh, known, weekly, weekFrom, rolling } = data;
    check([active, fresh, known, weekly].every(count) && validDay(weekFrom));
    Object.assign(doc, { active, new: fresh, known, weekly, weekFrom, rolling: summary(rolling) });
  } else {
    check(typeof data.partial === 'boolean');
    Object.assign(doc, { partial: data.partial }, summary(data));
    // Earlier reports have no decline field. Only monthly totals can include it.
    if (Object.hasOwn(data, 'declineResponses')) {
      check(count(data.declineResponses));
      doc.declineResponses = data.declineResponses;
    }
  }
  writeFileSync('archive/' + period + '.json', JSON.stringify(doc, null, 2) + '\n', { flag: 'wx' });
}

mkdirSync('archive');
await save(day, 'daily');
if (shift(day, 1).endsWith('-01')) await save(day.slice(0, 7), 'monthly');
console.log(day);
