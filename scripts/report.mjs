// Operator-only query. Keep access tokens out of command arguments and URLs.
import { validDay } from '../src/calendar.js';
const args = process.argv.slice(2);
const [from, to, mode] = args;
const declines = args.length === 1 && from === '--declines';
const base = new URL(process.env.REPORT_ORIGIN);
if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' ||
    base.search || base.hash || !/^[a-f0-9]{64}$/.test(process.env.REPORT_TOKEN || '')) {
  throw new Error('Use an HTTPS Worker origin and a private report token.');
}
if (!declines && (!validDay(from) || !validDay(to) || from > to || args.length > 3 ||
    (mode !== undefined && mode !== '--estimate'))) {
  throw new Error('Use --declines or two ordered UTC dates with an optional --estimate.');
}

const headers = { Authorization: 'Bearer ' + process.env.REPORT_TOKEN };
const options = { method: 'POST', redirect: 'error', headers };
let path = '/v1/declines/summary';
if (!declines) {
  path = mode === '--estimate' ? '/v1/estimate' : '/v1/range';
  headers['Content-Type'] = 'application/json';
  options.body = JSON.stringify({ from, to });
}
const response = await fetch(new URL(path, base), options);
if (!response.ok) throw new Error('Report failed with HTTP ' + response.status);
console.log(JSON.stringify(await response.json(), null, 2));
