import { timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { isoDay, validDay, validWindow } from './calendar.js';
import { checkIn, forget, keyed, prune } from './storage.js';
import { audience, dashboard, publishNext } from './reports.js';
import { historical } from './sketch.js';
import { countDecline, declineSummary } from './declines.js';

const PLATFORMS = new Set(['android', 'linux', 'windows', 'macos']);
const RELEASE = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})(?:-(alpha|beta|rc)\.[1-9]\d{0,3})?$/;
const PRIVATE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const fail = status => new Response(null, { status, headers: PRIVATE });

export function ready(env) {
  return /^[a-f0-9]{64}$/.test(env.DEVICE_PEPPER ?? '') &&
    /^[a-f0-9]{64}$/.test(env.REPORT_TOKEN ?? '') && env.DEVICE_PEPPER !== env.REPORT_TOKEN;
}

async function readBody(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
      request.headers.has('content-encoding') || Number(request.headers.get('content-length')) > 256 ||
      !request.body) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(256);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, size);
      size += value.length;
    }
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

// Content-Length can be absent on a streamed POST. Do not buffer its payload.
async function emptyBody(request) {
  const length = request.headers.get('content-length');
  if (request.headers.has('content-encoding') || (length !== null && length !== '0')) return false;
  if (!request.body) return true;
  const reader = request.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      if (value.byteLength) {
        await reader.cancel();
        return false;
      }
    }
  } catch {
    return false;
  }
}

function authorized(request, env) {
  const value = request.headers.get('authorization') ?? '';
  return /^Bearer [a-f0-9]{64}$/.test(value) &&
    timingSafeEqual(Buffer.from(value.slice(7)), Buffer.from(env.REPORT_TOKEN));
}

async function post(request, path, env, now) {
  const today = isoDay(now);
  if (!ready(env)) return fail(503);
  if (path === '/v1/declines/summary') {
    if (!authorized(request, env)) return fail(401);
    if (!await emptyBody(request)) return fail(400);
    return Response.json(await declineSummary(env.DB, today.slice(0, 7)), { headers: PRIVATE });
  }
  if (path === '/v1/range' || path === '/v1/estimate') {
    if (!authorized(request, env)) return fail(401);
    const range = await readBody(request);
    if (!range || Object.keys(range).length !== 2 || !validDay(range.from) || !validDay(range.to) ||
        range.from > range.to) return fail(400);
    if (path === '/v1/estimate') {
      if (range.to >= today) return fail(400);
      const result = await historical(env.DB, range.from, range.to);
      return result ? Response.json(result, { headers: PRIVATE }) : fail(422);
    }
    if (!validWindow(range.from, range.to, today, env)) return fail(400);
    const report = await audience(env.DB, range.from, range.to);
    return Response.json({ ...report, provisional: range.to === today }, { headers: PRIVATE });
  }
  if (path !== '/v1/check-in' && path !== '/v1/declined' && path !== '/v1/forget') return fail(404);
  if (path !== '/v1/forget' && (env.COLLECTION_ENABLED !== 'true' ||
      !validDay(env.START_DAY) || today < env.START_DAY)) return fail(503);

  // Exit before reading any device, IP or country data. All declines use
  // one limiter key per edge location, regardless of the source.
  if (path === '/v1/declined') {
    if (env.DECLINE_COUNTS_ENABLED !== 'true') return fail(503);
    if (['authorization', 'cookie', 'origin', 'referer'].some(name => request.headers.has(name)) ||
        !await emptyBody(request)) return fail(400);
    const { success } = await env.INGRESS.limit({ key: 'declined' });
    if (!success) return fail(429);
    await countDecline(env.DB, today.slice(0, 7));
    return new Response(null, { status: 204, headers: PRIVATE });
  }

  // Use only the edge-provided source for coarse abuse control. This value
  // never goes to D1. The limiter is local to a Cloudflare location.
  const source = request.headers.get('CF-Connecting-IP') ?? 'local';
  const key = keyed(env.DEVICE_PEPPER, 'rate:' + Math.floor(now.getTime() / 60_000), source);
  const { success } = await env.INGRESS.limit({ key });
  if (!success) return fail(429);

  const body = await readBody(request);
  if (!body || typeof body.id !== 'string' || !/^[0-9a-f]{64}$/.test(body.id)) return fail(400);
  if (path === '/v1/forget') {
    if (Object.keys(body).length !== 1) return fail(400);
    await forget(env, body.id);
  } else {
    if (Object.keys(body).length !== 3 || typeof body.version !== 'string' ||
        !RELEASE.test(body.version) || !PLATFORMS.has(body.platform)) return fail(400);
    const code = request.cf?.country;
    const country = /^[A-Z]{2}$/.test(code ?? '') && code !== 'XX' ? code : 'ZZ';
    await checkIn(env, today, body, country);
  }
  return new Response(null, { status: 204, headers: PRIVATE });
}

async function published(request, path, env, ctx) {
  const summary = path === '/v1/summary';
  const match = /^\/v1\/reports\/(20\d\d-(?:0[1-9]|1[0-2])(?:-\d\d)?)$/.exec(path);
  if (!summary && !match) return fail(404);
  if (match && match[1].length === 10 && !validDay(match[1])) return fail(404);
  const cache = globalThis.caches?.default;
  const cacheKey = new Request(request.url);
  const cached = await cache?.match(cacheKey);
  if (cached) return cached;
  let data;
  if (summary) data = JSON.stringify(await dashboard(env.DB));
  else {
    const row = await env.DB.prepare('SELECT document FROM reports WHERE period=?').bind(match[1]).first();
    if (!row) return fail(404);
    data = row.document;
  }
  const response = new Response(data, { headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': summary ? 'public, max-age=300, s-maxage=1800' : 'public, max-age=86400'
  } });
  if (cache) ctx.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
  return response;
}

export async function handle(request, env, ctx, now = new Date()) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/v1/')) return env.ASSETS.fetch(request);
  if (url.search || url.hash) return fail(400);
  if (request.method === 'POST') return post(request, url.pathname, env, now);
  if (request.method === 'GET') return published(request, url.pathname, env, ctx);
  return fail(405);
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, ctx);
    } catch {
      // A quota failure or missing migration must never look like a success.
      return fail(503);
    }
  },
  async scheduled(event, env) {
    const now = new Date(event.scheduledTime);
    const today = isoDay(now);
    // Redaction continues even when collection has been paused.
    try {
      if (ready(env)) await publishNext(env, today, now);
    } finally {
      await prune(env, today);
    }
  }
};
