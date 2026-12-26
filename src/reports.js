import { cutoff, monthStart, shift, validDay } from './calendar.js';
import { sketchDay } from './sketch.js';

export const MIN_GROUP = 20;

// Each row contributes once. The fast path handles all devices whose most
// recent day falls inside the range. For older ranges, find the latest month
// with a matching active bit, then the last label in force at the end of it.
// An earlier label in that month can still be in force on the first selected day.
const AUDIENCE = `
WITH bounds AS (SELECT ? AS lo, ? AS hi),
picked AS MATERIALIZED (
  SELECT d.first_day,
    CASE WHEN d.last_day <= b.hi THEN json_array(0, d.country, d.version, d.platform)
    ELSE (
      SELECT change.value
      FROM json_each(d.history) m, json_each(m.value, '$.changes') change
      WHERE m.key BETWEEN substr(b.lo,1,7) AND substr(b.hi,1,7)
        AND (json_extract(m.value,'$.mask') & (
          (1 << (CASE WHEN m.key=substr(b.hi,1,7) THEN CAST(substr(b.hi,9) AS INTEGER) ELSE 31 END))
          - (1 << (CASE WHEN m.key=substr(b.lo,1,7) THEN CAST(substr(b.lo,9) AS INTEGER)-1 ELSE 0 END))
        )) != 0
        AND (m.key < substr(b.hi,1,7) OR json_extract(change.value,'$[0]') <= CAST(substr(b.hi,9) AS INTEGER))
      ORDER BY m.key DESC, change.key DESC LIMIT 1
    ) END AS label
  FROM devices d CROSS JOIN bounds b
  WHERE d.first_day <= b.hi AND d.last_day >= b.lo
),
active AS MATERIALIZED (
  SELECT first_day, json_extract(label,'$[1]') AS country,
    json_extract(label,'$[2]') AS version, json_extract(label,'$[3]') AS platform
  FROM picked WHERE label IS NOT NULL
)
SELECT 'active' AS kind, '' AS name, count(*) AS n FROM active
UNION ALL SELECT 'new', '', count(*) FROM active, bounds WHERE first_day>=lo
`;

const GROUPS = `
UNION ALL SELECT 'countries', country, count(*) FROM active GROUP BY country
UNION ALL SELECT 'platforms', platform, count(*) FROM active GROUP BY platform
UNION ALL SELECT 'versions', version, n FROM (
  SELECT version, count(*) AS n FROM active GROUP BY version ORDER BY n DESC, version LIMIT 100
)
`;

export async function audience(db, from, to, breakdown = true) {
  const { results } = await db.prepare(AUDIENCE + (breakdown ? GROUPS : '')).bind(from, to).all();
  const result = { from, to, active: 0, new: 0, countries: [], platforms: [], versions: [] };
  for (const { kind, name, n } of results) {
    if (kind === 'active' || kind === 'new') result[kind] = n;
    else result[kind].push({ name, count: n });
  }
  for (const field of ['countries', 'versions', 'platforms']) {
    const rows = result[field];
    rows.sort((a,b) => b.count - a.count || a.name.localeCompare(b.name));
    const rest = result.active - rows.reduce((total, r) => total + r.count, 0);
    if (breakdown && rest > 0) rows.push({ name: 'Other', count: rest });
  }
  return result;
}

// Hide the smallest additional bucket when subtraction from the total would
// reveal a tiny remainder. Never publish joint country/version breakdowns.
export function publicGroups(rows) {
  const shown = [];
  let others = 0;
  for (const row of rows) {
    if (row.name === 'Other' || row.count < MIN_GROUP || shown.length >= 12) others += row.count;
    else shown.push(row);
  }
  if (others > 0 && others < MIN_GROUP && shown.length) others += shown.pop().count;
  if (others >= MIN_GROUP) shown.push({ name: 'Other', count: others });
  return shown;
}

function threshold(n) {
  return n >= MIN_GROUP ? n : null;
}

export function publishable(result) {
  const { from, to, active } = result;
  const counts = active >= MIN_GROUP;
  return {
    from, to, active: threshold(active),
    new: counts && active - result.new >= MIN_GROUP ? threshold(result.new) : null,
    countries: counts ? publicGroups(result.countries) : [],
    versions: counts ? publicGroups(result.versions) : [],
    platforms: counts ? publicGroups(result.platforms) : []
  };
}

export async function buildDocuments(env, day, now) {
  const db = env.DB;
  const since = env.START_DAY;
  const later = date => since > date ? since : date;
  const daily = publishable(await audience(db, day, day, false));
  const weekly = publishable(await audience(db, later(shift(day, -6)), day, false));
  const rolling = publishable(await audience(db, later(shift(day, -29)), day));
  const known = await db.prepare('SELECT count(*) AS n FROM devices WHERE first_day<=?').bind(day).first();
  const info = {
    schema: 1, method: 'foreground-v1', issued: now.toISOString(), revision: env.SOURCE_REVISION,
    since, threshold: MIN_GROUP
  };
  const documents = [{
    ...info, type: 'daily', period: day, active: daily.active, new: daily.new,
    known: threshold(known.n), weekly: weekly.active, weekFrom: weekly.from, rolling
  }];
  if (shift(day, 1).endsWith('-01')) {
    const first = monthStart(day);
    const summary = publishable(await audience(db, later(first), day));
    const period = day.slice(0, 7);
    const row = await db.prepare('SELECT count FROM monthly_declines WHERE month=?').bind(period).first();
    documents.push({
      ...info, type: 'monthly', period, partial: since > first, ...summary,
      declineResponses: threshold(row?.count ?? 0)
    });
  }
  return documents;
}

export async function publishNext(env, today, now) {
  if (env.COLLECTION_ENABLED !== 'true' || !validDay(env.START_DAY)) return;
  const latest = await env.DB.prepare(
    'SELECT period FROM reports WHERE length(period)=10 ORDER BY period DESC LIMIT 1'
  ).first();
  let day = latest ? shift(latest.period, 1) : env.START_DAY;
  if (day >= today) return;
  // Never manufacture a historical total from expired device details.
  if (shift(day, -29) < cutoff(today, env) && env.START_DAY < cutoff(today, env)) {
    day = shift(cutoff(today, env), 29);
  }
  const documents = await buildDocuments(env, day, now);
  const inserts = documents.map(doc => env.DB.prepare(
    'INSERT INTO reports(period, document) VALUES (?, ?) ON CONFLICT(period) DO NOTHING'
  ).bind(doc.period, JSON.stringify(doc)));
  const sketch = await sketchDay(env.DB, day);
  inserts.push(env.DB.prepare(
    'INSERT INTO sketches(day, registers) VALUES (?, ?) ON CONFLICT(day) DO NOTHING'
  ).bind(day, sketch));
  await env.DB.batch(inserts);
}

export async function dashboard(db) {
  // Closed dates only. Omit old breakdowns from the daily series to bound the payload.
  const { results: days } = await db.prepare(`SELECT period AS day,
      json_extract(document,'$.active') AS active, json_extract(document,'$.new') AS fresh,
      json_extract(document,'$.weekly') AS weekly, json_extract(document,'$.rolling.active') AS monthly
    FROM reports WHERE length(period)=10 ORDER BY period DESC LIMIT 90`).all();
  if (!days.length) return { latest: null, days: [], months: [], publishedDeclines: null };
  const latest = await db.prepare('SELECT document FROM reports WHERE period=?').bind(days[0].day).first();
  // Sum only released counts, including older reports outside the display
  // window. A total taken from the live counter would expose hidden months.
  const { results: months } = await db.prepare(`SELECT document,
      sum(json_extract(document, '$.declineResponses')) OVER () AS publishedDeclines
    FROM reports WHERE length(period)=7 ORDER BY period DESC LIMIT 36`).all();
  return {
    latest: JSON.parse(latest.document),
    days: days.reverse(),
    publishedDeclines: months[0]?.publishedDeclines ?? null,
    months: months.map(row => JSON.parse(row.document))
  };
}
