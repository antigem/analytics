import { createHmac } from 'node:crypto';
import { cutoff } from './calendar.js';

export function keyed(secret, scope, value) {
  return createHmac('sha256', secret).update(scope).update('\0').update(value).digest('hex');
}

export function append(history, day, oldest, country, version, platform) {
  const month = day.slice(0, 7);
  for (const m of Object.keys(history)) if (m < oldest.slice(0, 7)) delete history[m];
  const entry = history[month] ??= { mask: 0, changes: [] };
  const number = Number(day.slice(8));
  entry.mask |= 1 << (number - 1);
  const last = entry.changes.at(-1);
  if (!last || last[1] !== country || last[2] !== version || last[3] !== platform) {
    entry.changes.push([number, country, version, platform]);
  }
  return history;
}

// The identity index is not touched on a routine update. Retried requests cannot
// replace the first accepted country or version of the same UTC day.
export async function checkIn(env, day, body, country) {
  const digest = keyed(env.DEVICE_PEPPER, 'device-v1', body.id);
  const oldest = cutoff(day, env);
  const { version, platform } = body;
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare(
      'SELECT id, last_day, history FROM devices WHERE digest = ?'
    ).bind(digest).first();
    if (row && row.last_day >= day) return;
    const history = append(row ? JSON.parse(row.history) : {}, day, oldest, country, version, platform);
    const values = [day, country, version, platform, JSON.stringify(history)];
    const statement = row
      ? env.DB.prepare(`UPDATE devices SET last_day=?, country=?, version=?, platform=?, history=?
          WHERE id=? AND last_day=?`).bind(...values, row.id, row.last_day)
      : env.DB.prepare(`INSERT INTO devices (digest, first_day, last_day, country, version, platform, history)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(digest) DO NOTHING`).bind(digest, day, ...values);
    const result = await statement.run();
    if (result.meta.changes === 1) return;
    // Another check-in won this race. Re-read before advancing across midnight.
    if (row && !(await env.DB.prepare('SELECT 1 FROM devices WHERE id=?').bind(row.id).first())) return;
  }
  throw new Error('Concurrent update');
}

export async function forget(env, token) {
  const digest = keyed(env.DEVICE_PEPPER, 'device-v1', token);
  await env.DB.prepare('DELETE FROM devices WHERE digest=?').bind(digest).run();
}

// Sweep a bounded rowid interval each hour. The month and cursor advance
// atomically with redaction. An interrupted sweep resumes at the same boundary.
export async function prune(env, today) {
  const oldest = cutoff(today, env).slice(0, 7);
  const cursor = await env.DB.prepare("SELECT value FROM maintenance WHERE name='sweep'").first();
  const last = cursor ? JSON.parse(cursor.value) : { id: 0, oldest: '' };
  if (last.done && last.oldest === oldest) return;
  const start = last.done ? 0 : last.id;
  const segment = await env.DB.prepare(`SELECT MAX(id) AS stop, COUNT(*) AS n
      FROM (SELECT id FROM devices WHERE id>? ORDER BY id LIMIT 1000)`).bind(start).first();
  const next = {
    oldest: last.done || !last.oldest ? oldest : last.oldest,
    id: segment.stop ?? start, done: segment.n < 1000
  };
  await env.DB.batch([
    env.DB.prepare(`UPDATE devices SET history=(
        SELECT json_group_object(m.key, json(m.value)) FROM json_each(devices.history) m WHERE m.key>=?
      ) WHERE id>? AND id<=? AND EXISTS (
        SELECT 1 FROM json_each(devices.history) m WHERE m.key<?
      )`).bind(oldest, start, next.id, oldest),
    env.DB.prepare(`INSERT INTO maintenance(name, value) VALUES ('sweep', ?)
      ON CONFLICT(name) DO UPDATE SET value=excluded.value`).bind(JSON.stringify(next))
  ]);
}
