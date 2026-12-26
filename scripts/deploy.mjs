import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { validDay } from '../src/calendar.js';
import { ready } from '../src/worker.js';

const env = process.env;
const target = env.TARGET;
if (!['staging', 'production'].includes(target)) throw new Error('Choose a target environment.');
if (!env.CLOUDFLARE_API_TOKEN || !/^[\da-f]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID ?? '')) {
  throw new Error('Configure the Cloudflare account and token in the selected environment.');
}
const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
if (target === 'staging') config.name += '-staging';
const dbName = config.name;
const { DEVICE_PEPPER, REPORT_TOKEN, ...cliEnv } = env;
function wrangler(...args) {
  execFileSync('pnpm', ['run', 'cf', ...args], {
    stdio: 'inherit',
    env: { ...cliEnv, CI: 'true', WRANGLER_SEND_METRICS: 'false' }
  });
}

if (process.argv[2] === 'create') {
  if (env.D1_DATABASE_ID) throw new Error('A database ID is already configured for this environment.');
  wrangler('d1', 'create', dbName);
  process.exit(0);
}

if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(env.D1_DATABASE_ID ?? '') ||
    env.D1_DATABASE_ID === config.d1_databases[0].database_id) throw new Error('Set D1_DATABASE_ID.');
if (!ready(env)) throw new Error('Set two distinct 32-byte lowercase hex secrets.');
for (const flag of ['COLLECTION_ENABLED', 'DECLINE_COUNTS_ENABLED']) {
  if (env[flag] && !['true', 'false'].includes(env[flag])) {
    throw new Error(flag + ' must be true or false.');
  }
}
if (env.COLLECTION_ENABLED === 'true' && !validDay(env.START_DAY)) throw new Error('Set START_DAY first.');
if (env.START_DAY && !validDay(env.START_DAY)) throw new Error('Invalid START_DAY.');
if (env.HISTORY_MONTHS && !/^([2-9]|1[0-2])$/.test(env.HISTORY_MONTHS)) throw new Error('Invalid history window.');
if (!/^[0-9a-f]{40}$/.test(env.GITHUB_SHA ?? '')) throw new Error('Missing deployment commit.');

config.d1_databases[0].database_name = dbName;
config.d1_databases[0].database_id = env.D1_DATABASE_ID;
Object.assign(config.vars, {
  START_DAY: env.START_DAY || '',
  COLLECTION_ENABLED: env.COLLECTION_ENABLED || 'false',
  DECLINE_COUNTS_ENABLED: env.DECLINE_COUNTS_ENABLED || 'false',
  HISTORY_MONTHS: env.HISTORY_MONTHS || '3',
  SOURCE_REVISION: env.GITHUB_SHA
});
if (target === 'staging') config.ratelimits[0].namespace_id = '1002';
const path = 'wrangler.remote.json';
const dir = mkdtempSync(join(tmpdir(), 'antigem-worker-'));
const secrets = join(dir, 'worker-secrets.json');
try {
  writeFileSync(path, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
  writeFileSync(secrets, JSON.stringify({ DEVICE_PEPPER, REPORT_TOKEN }), { mode: 0o600 });
  try {
    wrangler('d1', 'migrations', 'apply', 'DB', '--remote', '--config', path);
    wrangler('deploy', '--config', path, '--secrets-file', secrets, '--message', 'AntiGem analytics ' + env.GITHUB_SHA);
  } finally {
    rmSync(path, { force: true });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
