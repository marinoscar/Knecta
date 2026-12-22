#!/usr/bin/env node
// End-to-end run of password sign-in through the real web UI (AUTH.11, #392,
// epic #381). Starts a throwaway stack and runs tests/e2e/specs/password-sign-in.spec.ts
// against it in a real (headful) Chromium window. On a machine without a
// desktop, run it under a virtual display:
//
//   xvfb-run -a node scripts/e2e-password.mjs            # build what is missing, run
//   xvfb-run -a node scripts/e2e-password.mjs --build    # rebuild the API and the web app first
//
// The stack: a fresh PostgreSQL database (migrated and seeded), the built API
// (`apps/api/dist`, no single sign-on provider so password sign-in is forced
// on (#477), INITIAL_ADMIN_AUTH=password) and the built web app (`apps/web/dist`) served
// with `/api` proxied to the API, as nginx does. Neo4j is not needed to sign in,
// so a preload (scripts/e2e/stub-neo4j.cjs) answers the API's start-up check.
//
// After the run the API's output is searched for every password the test used
// and for any Argon2 hash: a hit fails the run.
//
// Needs: a PostgreSQL server that can create databases (AUTH_E2E_PG_HOST,
// _PORT, _USER, _PASSWORD; default 127.0.0.1:5432 postgres/postgres), and a
// Playwright runner with its Chromium (`@playwright/test` installed in
// tests/e2e, or a `playwright` on the PATH; E2E_PLAYWRIGHT_BIN overrides).
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const apiDir = join(root, 'apps/api');
const webDir = join(root, 'apps/web');
const e2eDir = join(root, 'tests/e2e');
const require = createRequire(join(apiDir, 'package.json'));

const env = process.env;
const pg = {
  host: env.AUTH_E2E_PG_HOST || '127.0.0.1',
  port: Number(env.AUTH_E2E_PG_PORT || 5432),
  user: env.AUTH_E2E_PG_USER || 'postgres',
  password: env.AUTH_E2E_PG_PASSWORD || 'postgres',
};
const DB = env.E2E_DB_NAME || 'knecta_e2e_password';
const API_PORT = Number(env.E2E_API_PORT || 3100);
const WEB_PORT = Number(env.E2E_WEB_PORT || 4330);
const BASE_URL = `http://localhost:${WEB_PORT}`;
const ADMIN_EMAIL = 'ana.root@example.com';
const ADMIN_PASSWORD = 'amber-falcon-river-4471';
const rebuild = process.argv.includes('--build');

const work = join(tmpdir(), `knecta-e2e-password-${process.pid}`);
mkdirSync(work, { recursive: true });
const secretsFile = join(work, 'secrets.json');
const apiLogFile = join(work, 'api.log');
writeFileSync(secretsFile, '[]');

const log = (message) => console.log(`[e2e-password] ${message}`);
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
  log(`starting the API on port ${API_PORT} (password sign-in only)`);
  const apiEnv = {
    ...databaseEnv(),
    PORT: String(API_PORT),
    APP_URL: BASE_URL,
    JWT_SECRET: 'e2e-password-jwt-secret-minimum-32-characters',
    ENCRYPTION_KEY: 'e2e-password-encryption-key-32by',
    LOG_LEVEL: 'debug',
    OTEL_ENABLED: 'false',
    INITIAL_ADMIN_AUTH: 'password',
    INITIAL_ADMIN_EMAIL: ADMIN_EMAIL,
    INITIAL_ADMIN_PASSWORD: ADMIN_PASSWORD,
  };
  // No provider: nothing the developer's shell or an .env.test set may switch one on.
  // AUTH_PASSWORD_ENABLED is retired (#477): cleared so a stray value changes nothing.
  for (const key of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET', 'DATABASE_URL', 'AUTH_PASSWORD_ENABLED']) delete apiEnv[key];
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
  const dist = join(webDir, 'dist');
  webServer = http.createServer((req, res) => {
    const url = new URL(req.url, BASE_URL);
    if (url.pathname.startsWith('/api')) {
      // A stand-in for the client address nginx forwards: the test gives each phase its own, so
      // the per-address sign-in rate limit only meets the traffic of one phase.
      const forwarded = req.headers['x-e2e-client-address'] || '11.7.0.1';
      const headers = { ...req.headers, host: `127.0.0.1:${API_PORT}`, 'x-forwarded-for': String(forwarded) };
      delete headers['x-e2e-client-address'];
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

function playwrightBinary() {
  const candidates = [
    env.E2E_PLAYWRIGHT_BIN,
    join(e2eDir, 'node_modules/.bin/playwright'),
    join(root, 'node_modules/.bin/playwright'),
  ].filter(Boolean);
  return candidates.find((c) => existsSync(c)) ?? 'playwright';
}

function runSpec() {
  const bin = playwrightBinary();
  log(`running the browser test with ${bin}`);
  return new Promise((resolveRun) => {
    const child = spawn(bin, ['test', '-c', 'playwright.password.config.ts'], {
      cwd: e2eDir,
      stdio: 'inherit',
      env: {
        ...env,
        BASE_URL,
        E2E_ADMIN_EMAIL: ADMIN_EMAIL,
        E2E_ADMIN_PASSWORD: ADMIN_PASSWORD,
        E2E_SECRETS_FILE: secretsFile,
        E2E_OUTPUT_DIR: join(work, 'playwright-output'),
        // Chromium cannot use its sandbox as root (a container, CI containers).
        E2E_NO_SANDBOX: typeof process.getuid === 'function' && process.getuid() === 0 ? '1' : env.E2E_NO_SANDBOX || '',
      },
    });
    child.on('exit', (code) => resolveRun(code ?? 1));
  });
}

/** No password the test used, and no Argon2 hash, may be in what the API wrote. */
function scanApiLog() {
  writeFileSync(apiLogFile, apiOutput);
  const secrets = JSON.parse(readFileSync(secretsFile, 'utf8'));
  const found = [];
  if (apiOutput.length < 500) found.push('the API wrote almost nothing: the log check proves nothing');
  if (secrets.length < 5) found.push(`only ${secrets.length} passwords were recorded`);
  for (const secret of [...secrets, ADMIN_PASSWORD]) {
    if (apiOutput.includes(secret)) found.push('a password the test used appears in the API log');
  }
  if (apiOutput.includes('$argon2')) found.push('an Argon2 hash appears in the API log');
  return { found, secrets: secrets.length, bytes: apiOutput.length };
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
  const testCode = await runSpec();
  const scan = scanApiLog();
  log(`API log: ${scan.bytes} bytes searched for ${scan.secrets} recorded passwords and the first administrator's`);
  if (scan.found.length > 0) {
    for (const problem of scan.found) console.error(`[e2e-password] FAIL: ${problem}`);
    console.error(`[e2e-password] API log kept at ${apiLogFile}`);
  } else {
    log('the API log holds no password and no hash');
  }
  exitCode = testCode === 0 && scan.found.length === 0 ? 0 : 1;
  log(exitCode === 0 ? 'PASS' : 'FAIL');
} catch (error) {
  console.error(`[e2e-password] ${error.message}`);
  if (apiOutput) writeFileSync(apiLogFile, apiOutput);
} finally {
  await teardown();
}
process.exit(exitCode);
