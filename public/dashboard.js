const get = id => document.getElementById(id);
const put = (id, value) => { get(id).textContent = value; };
const format = new Intl.NumberFormat('en-US');
const short = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const places = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
const number = n => n == null ? '—' : format.format(n);
const date = iso => new Date(iso + 'T00:00:00Z').toLocaleDateString('en', {
  month: 'short', day: 'numeric', timeZone: 'UTC'
});
const make = (tag, content) => {
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  return node;
};
const platform = { android: 'Android', windows: 'Windows', linux: 'Linux', macos: 'macOS' };
function label(field, name) {
  if (name === 'Other') return name;
  if (field === 'countries') return name === 'ZZ' ? 'Unknown' : places?.of(name) || name;
  if (field === 'platforms') return platform[name] ?? name;
  return name;
}

let data;
function selected() {
  return data.months.find(row => row.period === get('period').value) || data.latest.rolling;
}

function breakdown() {
  const report = selected();
  const { active, from, to } = report;
  const total = active === null ? 'Active count withheld' : number(active) + ' active devices';
  const fresh = report.new === null ? '' : ' · ' + number(report.new) + ' first seen';
  put('summary', `${from} – ${to} UTC · ${total}${fresh}${report.partial ? ' · Partial month' : ''}`);
  get('document').href = '/v1/reports/' + (report.period || data.latest.period);
  for (const field of ['countries', 'versions', 'platforms']) {
    const parent = get(field);
    parent.replaceChildren();
    if (!report[field].length) {
      const notice = make('p', 'Too few devices to publish this group.');
      notice.className = 'muted';
      parent.append(notice);
      continue;
    }
    for (const { name, count } of report[field]) {
      const item = make('div');
      item.className = 'bar';
      const row = make('div');
      row.className = 'row';
      const title = label(field, name);
      row.append(make('b', title), make('span', number(count) + ' · ' + percent.format(count / active)));
      const bar = make('meter');
      bar.setAttribute('aria-label', title);
      bar.max = active;
      bar.value = count;
      item.append(row, bar);
      parent.append(item);
    }
  }
}

function showDeclines() {
  const latest = data.months[0];
  const labelMonth = r => r.period + (r.partial ? ' · partial' : '');
  put('declinePeriod', latest ? labelMonth(latest) + ' UTC' : 'Latest closed month');
  put('declineCount', number(latest?.declineResponses));
  put('declineTotal', number(data.publishedDeclines));
  put('declineNote', latest
    ? `Only closed months with at least ${data.latest.threshold} reported declines contribute to this total. A dash means unavailable or withheld.`
    : 'Monthly counts can appear after the first UTC month closes.');
  const rows = get('declineRows');
  rows.replaceChildren();
  for (const r of data.months) {
    const tr = make('tr');
    const link = make('a', 'JSON ↗');
    link.href = '/v1/reports/' + r.period;
    link.setAttribute('aria-label', 'View ' + r.period + ' report JSON');
    const cell = make('td');
    cell.append(link);
    tr.append(make('td', labelMonth(r)), make('td', number(r.declineResponses)), cell);
    rows.append(tr);
  }
  get('declineHistory').hidden = !latest;
}

function chart() {
  if (!data?.latest) return;
  const svg = get('graph');
  svg.replaceChildren();
  const draw = (tag, attrs, content) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (content != null) node.textContent = content;
    svg.append(node);
  };
  const width = Math.max(220, svg.clientWidth);
  const height = svg.clientHeight || 220;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const field = get('metric').value;
  const span = parseInt(get('range').value, 10);
  const end = Date.parse(data.latest.period);
  const offset = day => Math.round((end - Date.parse(day)) / 86400000);
  const days = data.days.filter(row => offset(row.day) < span);
  const body = get('values');
  body.replaceChildren();
  for (const row of [...days].reverse()) {
    const tr = make('tr');
    tr.append(make('td', row.day), ...['active','weekly','monthly','fresh'].map(key => make('td', number(row[key]))));
    body.append(tr);
  }
  const visible = days.filter(row => row[field] != null);
  const first = days[0];
  const last = days.at(-1);
  if (visible.length === 0) {
    put('delta', 'Counts below the publication threshold are hidden.');
    draw('text', { x: width / 2, y: height / 2, 'text-anchor': 'middle' }, 'No publishable data yet');
    return;
  }
  const rise = first[field] && last[field] && days.length > 1 ? last[field] / first[field] - 1 : null;
  const change = rise === null ? '' : ' · ' + (rise > 0 ? '+' : '') + percent.format(rise) + ' over this interval';
  put('delta', date(first.day) + ' – ' + date(last.day) + change);
  const max = Math.max(...visible.map(r => r[field]));
  const top = Math.ceil(max / 4) * 4;
  const len = offset(first.day);
  const x = row => len ? 51 + (1 - offset(row.day) / len) * (width - 62) : width / 2;
  const y = n => 12 + (1 - n / top) * (height - 46);
  for (let i = 0; i <= 4; i++) {
    const value = i * top / 4;
    draw('line', { x1: 50, x2: width - 9, y1: y(value), y2: y(value), stroke: 'var(--line)' });
    draw('text', { x: 42, y: y(value) + 4, 'text-anchor': 'end' }, short.format(value));
  }
  const labels = width > 580 && days.length > 3 ? [first, days[Math.floor(days.length/2)], last] :
    (len ? [first, last] : [first]);
  for (const [i,row] of labels.entries()) {
    draw('text', { x: x(row), y: height - 6,
      'text-anchor': len && !i ? 'start' : (len && row === last ? 'end' : 'middle') }, date(row.day));
  }
  let previous;
  const path = visible.map(row => {
    const connect = previous && offset(previous.day) - offset(row.day) === 1;
    previous = row;
    return (connect ? 'L' : 'M') + x(row) + ',' + y(row[field]);
  }).join(' ');
  draw('path', { d: path, stroke: 'currentColor', 'stroke-width': 2.5, 'stroke-linejoin': 'round', fill: 'none' });
  for (const row of visible) {
    draw('circle', { cx: x(row), cy: y(row[field]), r: visible.length < 35 ? 3.6 : 1.8, fill: 'currentColor' });
  }
}

function exportData() {
  const report = selected();
  const lines = [['from','to','metric','group','count']];
  for (const r of data.days) {
    lines.push([r.day,r.day,'daily','all',r.active], [r.day,r.day,'first_seen','all',r.fresh]);
  }
  for (const r of data.months) {
    lines.push([r.from,r.to,'decline_responses','all',r.declineResponses]);
  }
  lines.push([report.from,report.to,'active','all',report.active],
    [report.from,report.to,'first_seen','all',report.new]);
  for (const field of ['countries','versions','platforms']) {
    for (const row of report[field]) lines.push([report.from,report.to,field,row.name,row.count]);
  }
  const csv = lines.map(row => row.map(v => '"' + String(v ?? '').replaceAll('"','""') + '"').join(',')).join('\r\n');
  const link = make('a');
  link.download = `antigem-${report.from}-${report.to}.csv`;
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

async function load() {
  get('retry').hidden = true;
  try {
    const response = await fetch('/v1/summary', { credentials: 'omit' });
    if (!response.ok) throw new Error();
    data = await response.json();
    const latest = data.latest;
    if (!latest) {
      put('title', 'No reports published yet');
      put('reason', 'The first report will appear after a day of collection closes in UTC.');
      return;
    }
    put('stamp', `Through ${latest.period} UTC · Groups under ${latest.threshold} are withheld or combined`);
    put('daily', number(latest.active));
    put('weekly', number(latest.weekly));
    put('rolling', number(latest.rolling.active));
    put('known', number(latest.known));
    put('dayLabel', date(latest.period));
    put('weekLabel', date(latest.weekFrom) + ' – ' + date(latest.period));
    put('rollingLabel', date(latest.rolling.from) + ' – ' + date(latest.period));
    put('since', 'Since ' + latest.since);
    get('period').replaceChildren(new Option('Latest 30-day window', 'rolling'),
      ...data.months.map(r => new Option(r.period + (r.partial ? ' · partial' : ''), r.period)));
    get('report').hidden = get('tools').hidden = false;
    showDeclines();
    breakdown();
    chart();
    get('notice').hidden = true;
  } catch {
    data = null;
    get('report').hidden = get('tools').hidden = true;
    put('title', 'Reports are unavailable');
    put('reason', 'We could not load the latest report. Try again in a moment.');
    get('retry').hidden = false;
  }
}

get('metric').addEventListener('change', chart);
get('range').addEventListener('change', chart);
get('period').addEventListener('change', breakdown);
get('download').addEventListener('click', exportData);
get('print').addEventListener('click', () => window.print());
get('retry').addEventListener('click', load);
window.addEventListener('resize', chart);
load();
