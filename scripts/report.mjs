// Operator-only query. Keep access tokens out of command arguments and URLs.
import { validDay } from '../src/calendar.js';
const [from, to, mode] = process.argv.slice(2);
const base = new URL(process.env.REPORT_ORIGIN);
if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' ||
    base.search || base.hash || !validDay(from) || !validDay(to) || from > to ||
    !/^[a-f0-9]{64}$/.test(process.env.REPORT_TOKEN || '')) {
  throw new Error('Use an HTTPS Worker origin, a private report token and two ordered UTC dates.');
}
const response = await fetch(new URL(mode === '--estimate' ? '/v1/estimate' : '/v1/range', base), {
  method: 'POST', redirect: 'error',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.REPORT_TOKEN },
  body: JSON.stringify({ from, to })
});
if (!response.ok) throw new Error('Report failed with HTTP ' + response.status);
console.log(JSON.stringify(await response.json(), null, 2));
