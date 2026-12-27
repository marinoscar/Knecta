#!/usr/bin/env node
// Time zones through the real web UI (TZ.12, #1162, epic #1145). Starts a
// throwaway stack, stores three invented answers and runs
// tests/e2e/specs/time-zones.spec.ts in a real (headful) Chromium whose zone is
// America/Bogota. On a machine without a desktop:
//
//   xvfb-run -a node scripts/e2e/time-zones.mjs            # build what is missing, run
//   xvfb-run -a node scripts/e2e/time-zones.mjs --build    # rebuild the API and the web app first
//
// The stack: a fresh PostgreSQL database (migrated and seeded), the built API
// (`apps/api/dist`, password sign-in, no provider) and the built web app
// (`apps/web/dist`, or E2E_WEB_DIST) with `/api` proxied to the API. Nothing the
// spec does reads the graph, so stub-neo4j.cjs answers the API's start-up check.
// The answers, their ontology and the person who asked are written straight
// into the database: no model and no warehouse is called.
//
// Needs: a PostgreSQL server that can create databases (E2E_PG_HOST, _PORT,
// _USER, _PASSWORD; default 127.0.0.1:5432 postgres/postgres) and a Playwright
// runner with its Chromium (E2E_PLAYWRIGHT_BIN overrides).
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const apiDir = join(root, 'apps/api');
const webDir = join(root, 'apps/web');
const e2eDir = join(root, 'tests/e2e');
const require = createRequire(join(apiDir, 'package.json'));

const env = process.env;
const pg = {
  host: env.E2E_PG_HOST || '127.0.0.1',
  port: Number(env.E2E_PG_PORT || 5432),
  user: env.E2E_PG_USER || 'postgres',
  password: env.E2E_PG_PASSWORD || 'postgres',
};
const DB = env.E2E_DB_NAME || 'knecta_e2e_time_zones';
const API_PORT = Number(env.E2E_API_PORT || 3102);
const WEB_PORT = Number(env.E2E_WEB_PORT || 4332);
const BASE_URL = `http://localhost:${WEB_PORT}`;
const ADMIN_EMAIL = 'ana.morales@example.com';
const ADMIN_PASSWORD = 'amber-falcon-river-4471';
const rebuild = process.argv.includes('--build');

const work = join(tmpdir(), `knecta-e2e-time-zones-${process.pid}`);
mkdirSync(work, { recursive: true });
const apiLogFile = join(work, 'api.log');

const log = (message) => console.log(`[e2e-time-zones] ${message}`);
let apiProcess = null;
let webServer = null;
let apiOutput = '';

async function withAdminClient(fn) {
  const { Client } = require('pg');
  const client = new Client({ ...pg, database: 'postgres' });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

const databaseEnv = () => ({
  ...env,
  NODE_ENV: 'test',
  POSTGRES_HOST: pg.host,
  POSTGRES_PORT: String(pg.port),
  POSTGRES_USER: pg.user,
  POSTGRES_PASSWORD: pg.password,
  POSTGRES_DB: DB,
  POSTGRES_SSL: 'false',
});

function run(command, args, options) {
  execFileSync(command, args, { stdio: 'inherit', ...options });
}

async function prepareDatabase() {
  log(`creating database ${DB}`);
  await withAdminClient(async (client) => {
    await client.query(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`);
    await client.query(`CREATE DATABASE "${DB}"`);
  });
  run(process.execPath, ['scripts/prisma-env.js', 'migrate', 'deploy'], { cwd: apiDir, env: databaseEnv(), stdio: 'pipe' });
  run(process.execPath, ['scripts/prisma-env.js', 'db', 'seed'], { cwd: apiDir, env: databaseEnv(), stdio: 'pipe' });
  log('database migrated and seeded');
}

function buildIfNeeded() {
  if (rebuild || !existsSync(join(apiDir, 'dist/main.js'))) {
    log('building the API');
    run('npm', ['run', 'build'], { cwd: apiDir });
  }
  if (rebuild || !existsSync(join(webDir, 'dist/index.html'))) {
    log('building the web app');
    run('npx', ['vite', 'build'], { cwd: webDir, env: { ...env, NODE_OPTIONS: env.NODE_OPTIONS || '--max-old-space-size=6144' } });
  }
}

async function waitFor(url, label, timeoutMs = 90_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    if (apiProcess && apiProcess.exitCode !== null) throw new Error(`${label} exited with code ${apiProcess.exitCode}\n${apiOutput.slice(-3000)}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} did not answer ${url} in ${timeoutMs / 1000}s\n${apiOutput.slice(-3000)}`);
}

async function startApi() {
  log(`starting the API on port ${API_PORT}`);
  const apiEnv = {
    ...databaseEnv(),
    PORT: String(API_PORT),
    APP_URL: BASE_URL,
    JWT_SECRET: 'e2e-time-zones-jwt-secret-minimum-32-characters',
    ENCRYPTION_KEY: 'e2e-time-zones-encryption-key-32',
    LOG_LEVEL: 'info',
    OTEL_ENABLED: 'false',
    INITIAL_ADMIN_AUTH: 'password',
    INITIAL_ADMIN_EMAIL: ADMIN_EMAIL,
    INITIAL_ADMIN_PASSWORD: ADMIN_PASSWORD,
  };
  // No provider: password sign-in is then forced on
  for (const key of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET', 'DATABASE_URL']) delete apiEnv[key];
  apiProcess = spawn(process.execPath, ['-r', join(root, 'scripts/e2e/stub-neo4j.cjs'), 'dist/main.js'], {
    cwd: apiDir,
    env: apiEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const collect = (chunk) => {
    apiOutput += chunk.toString();
  };
  apiProcess.stdout.on('data', collect);
  apiProcess.stderr.on('data', collect);
  await waitFor(`http://127.0.0.1:${API_PORT}/api/health/live`, 'the API');
  log('API is up');
}

/** `yyyy-mm-dd` of an instant in a zone. */
const dayIn = (at, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
const shiftDay = (day, days) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The instant of 00:00 of a day in Europe/Madrid (UTC+1 or UTC+2). */
function madridMidnight(day) {
  for (const hours of [1, 2]) {
    const at = new Date(Date.parse(`${day}T00:00:00Z`) - hours * 3_600_000);
    const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
    if (time === '00:00') return at;
  }
  throw new Error(`no midnight for ${day} in Europe/Madrid`);
}

/**
 * "Last 7 days" changes at midnight in Madrid, and the next run of the spec's
 * schedule at 12:15 UTC. The answers must not be stored, nor the spec run,
 * across one of them: when one is close, wait until it has passed.
 */
async function awayFromTurns() {
  const nextRun = new Date();
  nextRun.setUTCHours(12, 15, 0, 0);
  if (nextRun.getTime() <= Date.now()) nextRun.setUTCDate(nextRun.getUTCDate() + 1);
  const turns = [madridMidnight(shiftDay(dayIn(new Date(), 'Europe/Madrid'), 1)), nextRun];
  const turn = turns.find((at) => at.getTime() - Date.now() < 5 * 60_000);
  if (!turn) return;
  log(`waiting until ${turn.toISOString()} has passed: an expected text changes then`);
  await new Promise((r) => setTimeout(r, turn.getTime() - Date.now() + 2000));
}

/**
 * One ontology and three answers about it, on days counted from today (the
 * Answers history and "Last 7 days" both are): one half an hour on each side of
 * the midnight that starts the last 7 days in Madrid, and a recent one two days
 * before today in Bogota. Bogota is never a day ahead of Madrid, so neither zone
 * ever calls that one "today" or "yesterday".
 */
async function storeAnswers() {
  const { Client } = require('pg');
  const client = new Client({ ...pg, database: DB });
  await client.connect();
  try {
    const today = dayIn(new Date(), 'Europe/Madrid');
    const todayInBogota = dayIn(new Date(), 'America/Bogota');
    const cut = madridMidnight(shiftDay(today, -6)).getTime();
    const answers = {
      recent: { at: new Date(`${shiftDay(todayInBogota, -2)}T14:05:00Z`), question: 'How many orders did Lima ship?' },
      inside: { at: new Date(cut + 30 * 60_000), question: 'Which warehouse sold the most coffee?' },
      outside: { at: new Date(cut - 30 * 60_000), question: 'What did returns cost last month?' },
    };
    const person = randomUUID();
    const model = randomUUID();
    const ontology = randomUUID();
    await client.query(`UPDATE users SET display_name = 'Ana Morales' WHERE email = $1`, [ADMIN_EMAIL]);
    await client.query(`INSERT INTO users (id, email, display_name, updated_at) VALUES ($1, 'carlos.mendoza@example.com', 'Carlos Mendoza', now())`, [person]);
    await client.query(`INSERT INTO semantic_models (id, name, status, model, updated_at) VALUES ($1, 'Invented orders', 'ready', '{}', now())`, [model]);
    await client.query(`INSERT INTO ontologies (id, name, semantic_model_id, status, updated_at) VALUES ($1, 'Invented orders', $2, 'ready', now())`, [ontology, model]);
    for (const { at, question } of Object.values(answers)) {
      const chat = randomUUID();
      await client.query(`INSERT INTO data_chats (id, name, ontology_id, owner_id, updated_at) VALUES ($1, $2, $3, $4, $5)`, [chat, question, ontology, person, at]);
      for (const [role, content, offset] of [['user', question, -1000], ['assistant', 'An invented answer.', 0]]) {
        await client.query(
          `INSERT INTO data_chat_messages (id, chat_id, role, content, metadata, status, created_at) VALUES ($1, $2, $3, $4, '{}', 'complete', $5)`,
          [randomUUID(), chat, role, content, new Date(at.getTime() + offset)],
        );
      }
    }
    return {
      E2E_ONTOLOGY_ID: ontology,
      E2E_RECENT_AT: answers.recent.at.toISOString(),
      E2E_QUESTION_INSIDE: answers.inside.question,
      E2E_QUESTION_OUTSIDE: answers.outside.question,
    };
  } finally {
    await client.end();
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.map': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** The built web app, with `/api` proxied to the API (what nginx does) and the SPA fallback. */
function startWeb() {
  const dist = env.E2E_WEB_DIST ? resolve(env.E2E_WEB_DIST) : join(webDir, 'dist');
  webServer = http.createServer((req, res) => {
    const url = new URL(req.url, BASE_URL);
    if (url.pathname.startsWith('/api')) {
      const headers = { ...req.headers, host: `127.0.0.1:${API_PORT}` };
      const upstream = http.request(
        { host: '127.0.0.1', port: API_PORT, method: req.method, path: req.url, headers },
        (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
        },
      );
      upstream.on('error', () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(upstream);
      return;
    }
    let file = join(dist, decodeURIComponent(url.pathname));
    if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) file = join(dist, 'index.html');
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  return new Promise((resolveListen) => webServer.listen(WEB_PORT, '127.0.0.1', () => {
    log(`web app on ${BASE_URL}`);
    resolveListen();
  }));
}

/**
 * A machine with Playwright preinstalled has `playwright` but not the
 * `@playwright/test` package the specs import: point the one at the other.
 */
function testPackagePath(bin) {
  if (existsSync(join(e2eDir, 'node_modules/@playwright/test'))) return undefined;
  const cli = execFileSync('sh', ['-c', `command -v "${bin}"`]).toString().trim();
  const runner = dirname(realpathSync(cli));
  if (!existsSync(join(runner, 'test.js'))) return undefined;
  const shim = join(work, 'node_path/@playwright/test');
  mkdirSync(shim, { recursive: true });
  writeFileSync(join(shim, 'index.js'), `module.exports = require(${JSON.stringify(join(runner, 'test.js'))});\n`);
  return join(work, 'node_path');
}

function runSpec(stored) {
  const candidates = [env.E2E_PLAYWRIGHT_BIN, join(e2eDir, 'node_modules/.bin/playwright'), join(root, 'node_modules/.bin/playwright')];
  const bin = candidates.find((c) => c && existsSync(c)) ?? 'playwright';
  log(`running the browser test with ${bin}`);
  return new Promise((done) => {
    const child = spawn(bin, ['test', '-c', 'playwright.time-zones.config.ts'], {
      cwd: e2eDir,
      stdio: 'inherit',
      env: {
        ...env,
        NODE_PATH: testPackagePath(bin) ?? env.NODE_PATH ?? '',
        ...stored,
        BASE_URL,
        E2E_ADMIN_EMAIL: ADMIN_EMAIL,
        E2E_ADMIN_PASSWORD: ADMIN_PASSWORD,
        E2E_OUTPUT_DIR: env.E2E_OUTPUT_DIR || join(work, 'playwright-output'),
        // Chromium cannot use its sandbox as root (a container, CI containers).
        E2E_NO_SANDBOX: typeof process.getuid === 'function' && process.getuid() === 0 ? '1' : env.E2E_NO_SANDBOX || '',
      },
    });
    child.on('exit', (code) => done(code ?? 1));
  });
}

async function teardown() {
  if (webServer) await new Promise((r) => webServer.close(r));
  if (apiProcess && apiProcess.exitCode === null) {
    apiProcess.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 1000));
    if (apiProcess.exitCode === null) apiProcess.kill('SIGKILL');
  }
  try {
    await withAdminClient((client) => client.query(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`));
  } catch (error) {
    log(`could not drop ${DB}: ${error.message}`);
  }
}

let exitCode = 1;
try {
  buildIfNeeded();
  await prepareDatabase();
  await startApi();
  await startWeb();
  await awayFromTurns();
  exitCode = await runSpec(await storeAnswers());
} catch (error) {
  console.error(`[e2e-time-zones] ${error.message}`);
} finally {
  if (exitCode !== 0 && apiOutput) {
    writeFileSync(apiLogFile, apiOutput);
    console.error(`[e2e-time-zones] API log kept at ${apiLogFile}`);
  }
  await teardown();
  log(exitCode === 0 ? 'PASS' : 'FAIL');
}
process.exit(exitCode);
