import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { handle } from '../src/worker.js';
import { checkIn, forget, prune } from '../src/storage.js';
import { audience, dashboard, publishNext, publicGroups } from '../src/reports.js';
import { estimate, historical, registers } from '../src/sketch.js';
import { shift, validDay } from '../src/calendar.js';

// Exercise the production SQL against SQLite. This does not emulate the edge,
// quotas, concurrent D1 connections, cron delivery or the Cloudflare control plane.
function fixture(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const dir = fileURLToPath(new URL('../migrations/', import.meta.url));
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    sql.exec(readFileSync(dir + file, 'utf8'));
  }
  const DB = {
    prepare(source) {
      const stmt = sql.prepare(source);
      return {
        args: [],
        bind(...args) { this.args = args; return this; },
        async first() { return stmt.get(...this.args) ?? null; },
        async all() { return { results: stmt.all(...this.args) }; },
        async run() { return { meta: stmt.run(...this.args) }; }
      };
    },
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        for (const statement of statements) await statement.run();
        sql.exec('COMMIT');
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    }
  };
  return {
    DB, sql,
    DEVICE_PEPPER: '1'.repeat(64), REPORT_TOKEN: '2'.repeat(64),
    HISTORY_MONTHS: '3', COLLECTION_ENABLED: 'true', START_DAY: '2026-01-01',
    SOURCE_REVISION: '0'.repeat(40), INGRESS: { limit: async () => ({ success: true }) }
  };
}

function body(n, version = '2.0.9') {
  return { id: n.toString(16).padStart(64, '0'), version, platform: 'android' };
}

function request(env, path, data, day = '2026-01-31', auth = false) {
  const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.42' };
  if (auth) headers.Authorization = 'Bearer ' + env.REPORT_TOKEN;
  const req = new Request('https://example.invalid/v1/' + path, data == null ? {} : {
    method: 'POST', headers, body: JSON.stringify(data)
  });
  Object.defineProperty(req, 'cf', { value: { country: 'NP' } });
  return handle(req, env, {}, new Date(day + 'T10:00:00Z'));
}

test('valid UTC dates and month transitions', () => {
  assert.equal(validDay('2024-02-29'), true);
  assert.equal(validDay('2025-02-29'), false);
  assert.equal(validDay('2025-02-01T13:00Z'), false);
  assert.equal(shift('2026-12-31', 1), '2027-01-01');
});

test('closed intake, strict request contract and edge rate limit', async t => {
  const env = fixture(t);
  assert.equal((await request({ ...env, DEVICE_PEPPER: '' }, 'check-in', body(1))).status, 503);
  env.COLLECTION_ENABLED = 'false';
  assert.equal((await request(env, 'check-in', body(1))).status, 503);
  env.COLLECTION_ENABLED = 'true';
  for (const data of [
    { ...body(1), country: 'US' }, { ...body(1), id: 'x' }, body(1, 'debug'),
    { ...body(1), platform: 'unknown' }, { ...body(1), extra: 'x'.repeat(500) }
  ]) assert.equal((await request(env, 'check-in', data)).status, 400);
  assert.equal((await request(env, 'check-in?anything=1', body(1))).status, 400);
  env.INGRESS.limit = async () => ({ success: false });
  assert.equal((await request(env, 'check-in', body(1))).status, 429);
  assert.equal(env.sql.prepare('SELECT count(*) AS n FROM devices').get().n, 0);
});

function emptyPost(env, path, at = '2026-01-31T23:59:59Z', headers = {}) {
  const req = new Request('https://example.invalid/v1/' + path, { method: 'POST', headers });
  Object.defineProperty(req, 'cf', { get() { assert.fail('Unexpected country lookup'); } });
  const read = req.headers.get.bind(req.headers);
  req.headers.get = name => {
    assert.notEqual(name.toLowerCase(), 'cf-connecting-ip');
    return read(name);
  };
  return handle(req, env, {}, new Date(at));
}

test('decline intake defaults off and rejects extra data, browser posts and rate-limited requests', async t => {
  const env = fixture(t);
  assert.equal((await emptyPost(env, 'declined')).status, 503);
  env.DECLINE_COUNTS_ENABLED = 'true';
  assert.equal((await emptyPost({ ...env, COLLECTION_ENABLED: 'false' }, 'declined')).status, 503);
  assert.equal((await emptyPost(env, 'declined', '2025-12-31T23:59:59Z')).status, 503);
  assert.equal((await request(env, 'declined')).status, 404);
  assert.equal((await emptyPost(env, 'declined?count=3')).status, 400);
  for (const data of [{}, { count: 100 }, body(2)]) {
    assert.equal((await request(env, 'declined', data)).status, 400);
  }
  for (const name of ['Authorization', 'Cookie', 'Origin', 'Referer', 'Content-Encoding', 'Content-Length']) {
    assert.equal((await emptyPost(env, 'declined', undefined, { [name]: '1' })).status, 400);
  }
  env.INGRESS.limit = async () => ({ success: false });
  assert.equal((await emptyPost(env, 'declined')).status, 429);
  assert.equal(env.sql.prepare('SELECT count(*) AS n FROM monthly_declines').get().n, 0);
});

test('empty declines update only a monthly counter and the private report survives cleanup', async t => {
  const env = fixture(t);
  const summary = 'declines/summary';
  const auth = { Authorization: 'Bearer ' + env.REPORT_TOKEN };
  assert.equal((await emptyPost(env, summary)).status, 401);
  assert.equal((await request(env, summary)).status, 404);
  assert.equal((await request(env, summary, {}, undefined, true)).status, 400);
  const initial = await emptyPost(env, summary, undefined, auth);
  assert.deepEqual(await initial.json(), { total: 0, months: [] });
  env.DECLINE_COUNTS_ENABLED = 'true';
  env.INGRESS.limit = async args => {
    assert.deepEqual(args, { key: 'declined' });
    return { success: true };
  };
  const feb = '2026-02-01T00:00:00Z';
  const responses = await Promise.all([
    emptyPost(env, 'declined', undefined, { 'Content-Length': '0' }),
    emptyPost(env, 'declined'), emptyPost(env, 'declined', feb)
  ]);
  assert.ok(responses.every(r => r.status === 204 && r.body === null));
  assert.equal(env.sql.prepare('SELECT count(*) AS n FROM devices').get().n, 0);
  assert.deepEqual(env.sql.prepare('SELECT * FROM monthly_declines ORDER BY month').all().map(r => ({ ...r })), [
    { month: '2026-01', count: 2 }, { month: '2026-02', count: 1 }
  ]);
  env.COLLECTION_ENABLED = 'false';
  const result = await emptyPost(env, summary, feb, auth);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), {
    total: 3, months: [
      { month: '2026-01', count: 2, provisional: false },
      { month: '2026-02', count: 1, provisional: true }
    ]
  });
  await prune(env, '2026-08-01');
  const later = await emptyPost(env, summary, '2026-08-01T10:00:00Z', auth);
  assert.equal((await later.json()).total, 3);
});

test('public decline counts cover closed, publishable months only and never increase activity', async t => {
  const env = fixture(t);
  env.START_DAY = '2026-01-31';
  env.DECLINE_COUNTS_ENABLED = 'true';
  for (let i = 0; i < 20; i++) await emptyPost(env, 'declined');
  assert.equal((await dashboard(env.DB)).publishedDeclines, null);
  await publishNext(env, '2026-02-01', new Date('2026-02-01T00:17:00Z'));
  const jan = await (await request(env, 'reports/2026-01')).json();
  assert.equal(jan.declineResponses, 20);
  assert.equal(jan.active, null);
  assert.equal(jan.new, null);
  const day = await (await request(env, 'reports/2026-01-31')).json();
  assert.equal('declineResponses' in day, false);
  assert.equal('declineResponses' in day.rolling, false);
  assert.equal(day.known, null);
  await emptyPost(env, 'declined', '2026-02-14T00:00:00Z');
  for (let i = 0; i < 21; i++) await emptyPost(env, 'declined', '2026-03-01T00:00:00Z');
  for (let day = '2026-02-02'; day <= '2026-03-01'; day = shift(day, 1)) {
    await publishNext(env, day, new Date(day + 'T00:17:00Z'));
  }
  const dashboardResponse = await (await request(env, 'summary')).json();
  assert.equal(dashboardResponse.months[0].declineResponses, null);
  assert.equal(dashboardResponse.publishedDeclines, 20);
  for (let day = '2026-03-02'; day <= '2026-04-01'; day = shift(day, 1)) {
    await publishNext(env, day, new Date(day + 'T00:17:00Z'));
  }
  assert.equal((await dashboard(env.DB)).publishedDeclines, 41);
});

test('first concurrent check-in wins, retries collapse and deletion works while paused', async t => {
  const env = fixture(t);
  const data = body(17, '3.0.0-beta.2');
  const results = await Promise.all([request(env, 'check-in', data), request(env, 'check-in', data)]);
  assert.ok(results.every(r => r.status === 204));
  await request(env, 'check-in', body(17, '3.0.0'));
  const rows = env.sql.prepare('SELECT * FROM devices').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].version, data.version);
  assert.equal(rows[0].country, 'NP');
  assert.equal(JSON.parse(rows[0].history)['2026-01'].mask, 2 ** 30);
  assert.equal(JSON.stringify(rows).includes(data.id), false);
  assert.equal(JSON.stringify(rows).includes('192.0.2.42'), false);
  env.COLLECTION_ENABLED = 'false';
  for (let i = 0; i < 2; i++) {
    assert.equal((await request(env, 'forget', { id: data.id })).status, 204);
  }
  assert.equal(env.sql.prepare('SELECT count(*) AS n FROM devices').get().n, 0);
});

test('distinct ranges use the final observed attributes in each requested period', async t => {
  const env = fixture(t);
  const rows = [
    ['2026-01-03', 1, '2.0.8', 'NP'], ['2026-01-11', 1, '2.0.8', 'NP'],
    ['2026-01-25', 1, '2.0.9', 'IN'], ['2026-01-31', 2, '2.0.9', 'NP'],
    ['2026-02-01', 1, '2.1.0', 'GB'], ['2026-02-02', 2, '2.1.0', 'IN'],
    ['2026-02-28', 1, '2.2.0', 'ZZ'], ['2026-03-01', 3, '3.0.0', 'US']
  ];
  for (const [day, id, version, country] of rows) await checkIn(env, day, body(id, version), country);
  const dates = ['2026-01-01','2026-01-05','2026-01-11','2026-01-14','2026-01-25','2026-01-31',
    '2026-02-01','2026-02-02','2026-02-10','2026-02-28','2026-03-01'];
  for (const from of dates) {
    for (const to of dates.filter(d => d >= from)) {
      const active = new Map();
      const first = new Map();
      for (const row of rows) {
        if (!first.has(row[1])) first.set(row[1], row[0]);
        if (row[0] >= from && row[0] <= to) active.set(row[1], row);
      }
      const r = await audience(env.DB, from, to);
      assert.equal(r.active, active.size);
      assert.equal(r.new, [...active.keys()].filter(id => first.get(id) >= from).length);
      for (const [index, field] of [[2,'versions'], [3,'countries']]) {
        const expected = {};
        for (const row of active.values()) expected[row[index]] = (expected[row[index]] ?? 0) + 1;
        assert.deepEqual(Object.fromEntries(r[field].map(b => [b.name, b.count])), expected);
      }
    }
  }
});

test('private queries are bounded and require a separate bearer token', async t => {
  const env = fixture(t);
  const range = { from: '2026-03-01', to: '2026-05-01' };
  assert.equal((await request(env, 'range', range)).status, 401);
  assert.equal((await request(env, 'estimate', range)).status, 401);
  assert.equal((await request(env, 'range', range, '2026-05-01', true)).status, 200);
  assert.equal((await request(env, 'range', range, '2026-07-01', true)).status, 400);
  assert.equal((await request(env, 'estimate', range, '2026-07-01', true)).status, 422);
});

test('small groups and small complements disappear from public reports', () => {
  const data = [{ name: 'A', count: 100 }, { name: 'B', count: 30 }, { name: 'C', count: 2 }];
  assert.deepEqual(publicGroups(data), [data[0], { name: 'Other', count: 32 }]);
  assert.deepEqual(publicGroups([{ name: 'A', count: 19 }]), []);
});

test('closed reports are archived once and sketches survive deletion of details', async t => {
  const env = fixture(t);
  env.START_DAY = '2026-01-31';
  for (let id = 1; id <= 32; id++) {
    await checkIn(env, '2026-01-31', body(id), id === 1 ? 'NP' : 'US');
    await checkIn(env, '2026-02-01', body(id), 'US');
  }
  const jan = new Date('2026-02-01T00:17:00Z');
  await publishNext(env, '2026-02-01', jan);
  await publishNext(env, '2026-02-01', jan);
  const first = await dashboard(env.DB);
  assert.equal(first.days.length, 1);
  assert.equal(first.months.length, 1);
  assert.equal(first.months[0].partial, true);
  assert.equal(first.latest.active, 32);
  assert.equal(first.latest.new, null);
  assert.deepEqual(first.latest.rolling.countries, [{ name: 'Other', count: 32 }]);
  assert.equal(JSON.stringify(first).includes('NP'), false);
  const response = await request(env, 'reports/2026-01');
  assert.deepEqual(await response.json(), first.months[0]);
  await publishNext(env, '2026-02-02', new Date('2026-02-02T00:17:00Z'));
  await forget(env, body(1).id);
  await prune(env, '2026-05-01');
  const stored = env.sql.prepare('SELECT history FROM devices LIMIT 1').get();
  assert.deepEqual(Object.keys(JSON.parse(stored.history)), ['2026-02']);
  assert.equal((await dashboard(env.DB)).months[0].active, 32);
  const estimate1 = await historical(env.DB, '2026-01-31', '2026-02-01');
  assert.equal(estimate1.approximate, true);
  assert.ok(Math.abs(estimate1.estimatedActive - 32) < 5);
  assert.equal(await historical(env.DB, '2026-01-31', '2026-02-02'), null);
});

test('empty sketches stay empty and rank zero prefixes are bounded', () => {
  assert.equal(estimate(registers({})), 0);
  assert.equal(registers({ fff: '00000000' })[4095], 33);
});
