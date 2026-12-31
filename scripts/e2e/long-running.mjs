#!/usr/bin/env node
// Long-running work in the browser (#832, epic #812): a dropped network and a
// reload in the middle of five processes. Starts a throwaway stack, installs the
// built-in sample suite and runs tests/e2e/specs/long-running.spec.ts in a real
// (headful) Chromium. On a machine without a desktop:
//
//   xvfb-run -a node scripts/e2e/long-running.mjs            # build what is missing, run
//   xvfb-run -a node scripts/e2e/long-running.mjs --build    # rebuild the API and the web app first
//
// `--suite question-usage` runs tests/e2e/specs/question-usage.spec.ts (#1060)
// instead, with the questions of question-usage-questions.mjs, and
// `--suite change-history` tests/e2e/specs/change-history.spec.ts (#1178).
// `--suite business-first` runs tests/e2e/specs/business-first.spec.ts (#1237) on
// data of its own: a suite with a `<suite>-setup.mjs` gets that in place of the
// sample suite.
// `--suite excel-workbooks` runs tests/e2e/specs/excel-workbooks.spec.ts (#1268):
// its set-up installs the sample data, and the stack is served through a real
// nginx with the repository's infra/nginx/nginx.conf (nginx must be installed).
// `--suite ontology-start` runs tests/e2e/specs/ontology-start.spec.ts (#1296):
// new ontologies from a file and domains, through nginx too, with no data.
// `--suite query-connection` runs tests/e2e/specs/query-connection.spec.ts
// (#1324): a dataset from a query on a connection the model does not read, with
// three databases of its own, through nginx too.
// `--suite model-selection` runs tests/e2e/specs/model-selection.spec.ts
// (#1395): two model servers of its own, no environment provider, Neo4j stood
// in, and every address the API connects to is checked at the end.
// `--suite semantic-context` runs tests/e2e/specs/semantic-context.spec.ts
// (#1351): a model from notes, files and the tables of the hard test schema, then
// an update of what a changed context affects.
// `--suite access-control` runs tests/e2e/specs/access-control.spec.ts (#1386):
// a shared connection and ontology, a Viewer who asks, and the access removed.
// `--suite connection-to-answer` runs tests/e2e/specs/connection-to-answer.spec.ts
// (#1515): from a workbook to an answer with data, and the file round trips
// (workbook, package, YAML), through nginx.
//
// Arguments after `--` go to Playwright (`-- -g "data import"`). `--serve` runs
// no test: it keeps the stack up for a person to look at, until Ctrl+C.
//
// The stack: a fresh PostgreSQL database, the built API (`apps/api/dist`), the
// built web app behind one origin with `/api` proxied (what nginx does), a real
// Neo4j, and the stand-ins of long-running-stubs.mjs for the model, the bucket
// and a slow warehouse. No provider key is used and nothing leaves this machine:
// api-outbound-guard.cjs, preloaded into the API, sends the provider's address
// to the stand-in model and refuses every other outside host.
//
// Needs: PostgreSQL that can create databases and roles (E2E_PG_HOST, _PORT,
// _USER, _PASSWORD; default 127.0.0.1:5432 postgres/postgres), Neo4j
// (NEO4J_HOST, _PORT, _PASSWORD; default 127.0.0.1:7687 neo4j/knecta-neo4j) and
// a Playwright runner with Chromium (E2E_PLAYWRIGHT_BIN overrides).
// E2E_NEO4J_STUB=1, for a machine without Neo4j (never set in CI), or a set-up
// with `neo4jStub`, preloads stub-neo4j.cjs into the API: only for a suite that
// looks at no graph.
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStubs } from './long-running-stubs.mjs';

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
const DB = env.E2E_DB_NAME || 'knecta_e2e_long';
const BENCH_DB = `${DB}_bench`;
/** The data source of a suite with its own set-up. */
const DATA_DB = `${DB}_data`;
const API_PORT = Number(env.E2E_API_PORT || 3183);
const WEB_PORT = Number(env.E2E_WEB_PORT || 4383);
const MODEL_PORT = Number(env.E2E_MODEL_PORT || 4384);
const S3_PORT = Number(env.E2E_S3_PORT || 4385);
const PROXY_PORT = Number(env.E2E_PROXY_PORT || 4386);
const BASE_URL = `http://localhost:${WEB_PORT}`;
/** Behind nginx, the built web app is served here and nginx takes WEB_PORT. */
const STATIC_PORT = Number(env.E2E_STATIC_PORT || 4387);
/** The only tables a test may lock, to hold a job in the middle. */
const LOCKABLE = ['semantic_model_elements', 'ontology_concepts'];
const ADMIN_EMAIL = 'ana.morales@example.com';
const SUITE = 'knecta-fixture';
const rebuild = process.argv.includes('--build');
const suite = process.argv.includes('--suite') ? process.argv[process.argv.indexOf('--suite') + 1] : null;
// A suite that asks questions has them in `<suite>-questions.mjs` beside this file.
const questionsFile = suite && join(root, `scripts/e2e/${suite}-questions.mjs`);
const scripted = questionsFile && existsSync(questionsFile) ? (await import(questionsFile)).answers : undefined;
const setupFile = suite && join(root, `scripts/e2e/${suite}-setup.mjs`);
const setup = setupFile && existsSync(setupFile) ? await import(setupFile) : null;
const playwrightArgs = process.argv.includes('--') ? process.argv.slice(process.argv.indexOf('--') + 1) : [];

const work = env.E2E_WORK_DIR || join(tmpdir(), `knecta-e2e-long-${process.pid}`);
mkdirSync(work, { recursive: true });
const apiLogFile = join(work, 'api.log');
const refusedFile = join(work, 'refused-hosts.log');
/** Every address the API opened a connection to, for a suite that checks them. */
const contactedFile = join(work, 'contacted-hosts.log');

const log = (message) => console.log(`[e2e-long] ${message}`);
const research = { subQuestions: [], answers: scripted, queryDraft: setup?.queryDraft, describe: setup?.describe };
let apiProcess = null;
let webServer = null;
let nginxProcess = null;
let lockClient = null;
let stubs = null;
let token = null;

async function withAdminClient(fn, database = 'postgres') {
  const { Client } = require('pg');
  const client = new Client({ ...pg, database });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

const dropDatabases = () =>
  withAdminClient(async (client) => {
    await client.query(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`);
    await client.query(`DROP DATABASE IF EXISTS "${BENCH_DB}" WITH (FORCE)`);
    await client.query(`DROP DATABASE IF EXISTS "${DATA_DB}" WITH (FORCE)`);
    await client.query(`DROP ROLE IF EXISTS "${BENCH_DB}_ro"`);
  });

const databaseEnv = () => ({
  ...env,
  NODE_ENV: 'test', // switches the test sign-in on
  POSTGRES_HOST: pg.host,
  POSTGRES_PORT: String(pg.port),
  POSTGRES_USER: pg.user,
  POSTGRES_PASSWORD: pg.password,
  POSTGRES_DB: DB,
  POSTGRES_SSL: 'false',
});

function buildIfNeeded() {
  if (rebuild || !existsSync(join(apiDir, 'dist/main.js'))) {
    log('building the API');
    execFileSync('npm', ['run', 'build'], { cwd: apiDir, stdio: 'inherit' });
  }
  if (rebuild || !existsSync(join(webDir, 'dist/index.html'))) {
    log('building the web app');
    execFileSync('npx', ['vite', 'build'], { cwd: webDir, stdio: 'inherit', env: { ...env, NODE_OPTIONS: env.NODE_OPTIONS || '--max-old-space-size=6144' } });
  }
}

async function prepareDatabase() {
  log(`creating database ${DB}`);
  await dropDatabases();
  await withAdminClient((client) => client.query(`CREATE DATABASE "${DB}"`));
  const options = { cwd: apiDir, env: databaseEnv(), stdio: 'pipe' };
  execFileSync(process.execPath, ['scripts/prisma-env.js', 'migrate', 'deploy'], options);
  execFileSync(process.execPath, ['scripts/prisma-env.js', 'db', 'seed'], options);
}

async function startApi() {
  log(`starting the API on port ${API_PORT}`);
  const apiEnv = {
    ...databaseEnv(),
    PORT: String(API_PORT),
    APP_URL: BASE_URL,
    JWT_SECRET: 'e2e-long-running-jwt-secret-of-32-characters',
    ENCRYPTION_KEY: 'e2e-long-running-encryption-32by',
    LOG_LEVEL: 'info',
    OTEL_ENABLED: 'false',
    INITIAL_ADMIN_EMAIL: ADMIN_EMAIL,
    // The API starts only with a way to sign in; the tests use the test sign-in
    GOOGLE_CLIENT_ID: 'stub',
    GOOGLE_CLIENT_SECRET: 'stub',
    NEO4J_HOST: env.NEO4J_HOST || '127.0.0.1',
    NEO4J_PORT: env.NEO4J_PORT || '7687',
    NEO4J_USER: env.NEO4J_USER || 'neo4j',
    NEO4J_PASSWORD: env.NEO4J_PASSWORD || 'knecta-neo4j',
    BENCHMARK_DB_NAME: BENCH_DB,
    // The stand-ins. The provider is called at its own address (#879), which the
    // preload redirects; the AWS SDK reads its endpoint itself.
    E2E_STAND_IN_URL: `http://127.0.0.1:${MODEL_PORT}/v1`,
    E2E_REFUSED_FILE: refusedFile,
    ...(setup?.modelServers ? { E2E_CONTACTED_FILE: contactedFile } : {}),
    E2E_ALLOWED_HOSTS: [pg.host, env.NEO4J_HOST, ...(setup?.outboundHosts ?? [])].filter(Boolean).join(','),
    LLM_DEFAULT_PROVIDER: 'openai',
    OPENAI_API_KEY: 'sk-stub',
    OPENAI_MODEL: 'gpt-4o',
    STORAGE_PROVIDER: 's3',
    S3_BUCKET: 'knecta-e2e',
    S3_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'stub',
    AWS_SECRET_ACCESS_KEY: 'stub-secret',
    AWS_ENDPOINT_URL_S3: `http://127.0.0.1:${S3_PORT}`,
    AWS_REQUEST_CHECKSUM_CALCULATION: 'WHEN_REQUIRED',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };
  for (const key of ['DATABASE_URL', 'ANTHROPIC_API_KEY', 'AZURE_OPENAI_API_KEY', 'MICROSOFT_CLIENT_ID', 'HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete apiEnv[key];
  // A suite with providers of its own: the environment gives the API none
  if (setup?.ownProviders) for (const key of ['LLM_DEFAULT_PROVIDER', 'OPENAI_API_KEY', 'OPENAI_MODEL']) delete apiEnv[key];
  rmSync(refusedFile, { force: true });
  const guard = join(root, 'scripts/e2e/api-outbound-guard.cjs');
  const graph = env.E2E_NEO4J_STUB === '1' || setup?.neo4jStub ? ['--require', join(root, 'scripts/e2e/stub-neo4j.cjs')] : [];
  apiProcess = spawn(process.execPath, ['--require', guard, ...graph, 'dist/main.js'], { cwd: apiDir, env: apiEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  // Appended: a test may restart the API, and the log of both runs is wanted
  const out = createWriteStream(apiLogFile, { flags: 'a' });
  apiProcess.stdout.pipe(out, { end: false });
  apiProcess.stderr.pipe(out, { end: false });
  await until('the API to answer', async () => {
    if (apiProcess.exitCode !== null) throw new Error(`the API exited with code ${apiProcess.exitCode}`);
    return (await fetch(`http://127.0.0.1:${API_PORT}/api/health/live`).catch(() => null))?.ok;
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** The addresses the API connected to, as written by its preload. */
const contactedHosts = () => (existsSync(contactedFile) ? [...new Set(readFileSync(contactedFile, 'utf8').split('\n').filter(Boolean))].sort() : []);

/** Only the database, the S3 stand-in and the suite's model servers, and each of those was used. */
function checkContacted() {
  const contacted = contactedHosts();
  log(`the API connected to: ${contacted.join(', ')}`);
  const allowed = [`${pg.host}:${pg.port}`, `localhost:${pg.port}`, `127.0.0.1:${S3_PORT}`, ...setup.modelServers];
  const others = contacted.filter((address) => !allowed.includes(address));
  const unused = setup.modelServers.filter((address) => !contacted.includes(address));
  if (others.length > 0) throw new Error(`FAIL: the API connected to other addresses: ${others.join(', ')}`);
  if (unused.length > 0) throw new Error(`FAIL: the API never connected to ${unused.join(', ')}`);
}

/** Outside hosts the API tried to reach, as written by its preload. */
const refusedHosts = () => (existsSync(refusedFile) ? [...new Set(readFileSync(refusedFile, 'utf8').split('\n').filter(Boolean))] : []);

async function stopApi() {
  if (!apiProcess || apiProcess.exitCode !== null) return;
  const exited = new Promise((r) => apiProcess.once('exit', r));
  apiProcess.kill('SIGTERM');
  const kill = setTimeout(() => apiProcess.kill('SIGKILL'), 10_000);
  await exited;
  clearTimeout(kill);
}

async function unlockTable() {
  const client = lockClient;
  lockClient = null;
  if (!client) return;
  await client.query('ROLLBACK');
  await client.end();
}

/** Holds every read and write of one table of the API's database until `unlockTable`. */
async function lockTable(table) {
  if (!LOCKABLE.includes(table)) throw new Error(`the table ${table} may not be locked`);
  await unlockTable();
  const { Client } = require('pg');
  lockClient = new Client({ ...pg, database: DB });
  await lockClient.connect();
  await lockClient.query('BEGIN');
  await lockClient.query(`LOCK TABLE "${table}" IN ACCESS EXCLUSIVE MODE`);
}

/** What a test asks of the stack itself: POST /__e2e/<what>. */
async function control(url) {
  if (url.pathname === '/__e2e/lock') await lockTable(url.searchParams.get('table'));
  else if (url.pathname === '/__e2e/unlock') await unlockTable();
  else if (url.pathname === '/__e2e/restart-api') {
    // As a deployment does: SIGTERM, then a new process
    await stopApi();
    await startApi();
  } else throw new Error(`unknown control ${url.pathname}`);
}

/**
 * The built web app with `/api` proxied to the API, and the SPA fallback.
 * `POST /__e2e/cut` drops every open proxied request: a real network that goes
 * away also breaks the streams that are open, the browser's offline mode does not.
 */
function startWeb(port) {
  const dist = join(webDir, 'dist');
  const open = new Set();
  webServer = http.createServer((req, res) => {
    const url = new URL(req.url, BASE_URL);
    if (url.pathname === '/__e2e/cut') {
      open.forEach((socket) => socket.destroy());
      return res.writeHead(204).end();
    }
    if (url.pathname.startsWith('/__e2e/')) {
      control(url).then(
        () => res.writeHead(204).end(),
        (error) => res.writeHead(500, { 'content-type': 'text/plain' }).end(error.message),
      );
      return undefined;
    }
    if (url.pathname.startsWith('/api')) {
      const upstream = http.request(
        { host: '127.0.0.1', port: API_PORT, method: req.method, path: req.url, headers: { ...req.headers, host: `127.0.0.1:${API_PORT}` } },
        (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
        },
      );
      upstream.on('error', () => res.destroy());
      const socket = req.socket;
      open.add(socket);
      res.on('close', () => {
        open.delete(socket);
        upstream.destroy();
      });
      req.pipe(upstream);
      return undefined;
    }
    let file = join(dist, decodeURIComponent(url.pathname));
    if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) file = join(dist, 'index.html');
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    createReadStream(file).pipe(res);
    return undefined;
  });
  return new Promise((listening) => webServer.listen(port, '127.0.0.1', listening));
}

/**
 * A real nginx on WEB_PORT with the repository's own configuration: only the
 * upstream addresses, the listen port and the files it writes are changed.
 */
async function startNginx() {
  const dir = join(work, 'nginx');
  mkdirSync(dir, { recursive: true });
  const temp = ['client_body', 'proxy', 'fastcgi', 'uwsgi', 'scgi'].map((n) => `    ${n}_temp_path ${join(dir, n)};`).join('\n');
  const changes = [
    ['server api:3000;', `server 127.0.0.1:${API_PORT};`],
    ['server web:5173;', `server 127.0.0.1:${STATIC_PORT};`],
    ['listen 80;', `listen 127.0.0.1:${WEB_PORT};`],
    ['/var/log/nginx/error.log', join(dir, 'error.log')],
    ['/var/log/nginx/access.log', join(dir, 'access.log')],
    ['/var/run/nginx.pid', join(dir, 'nginx.pid')],
    ['http {', `http {\n${temp}`],
  ];
  let conf = readFileSync(join(root, 'infra/nginx/nginx.conf'), 'utf8');
  for (const [from, to] of changes) {
    if (!conf.includes(from)) throw new Error(`infra/nginx/nginx.conf no longer has "${from}"`);
    conf = conf.replace(from, to);
  }
  // As root the workers would run as nobody and could not write here
  if (typeof process.getuid === 'function' && process.getuid() === 0) conf = `user root;\n${conf}`;
  writeFileSync(join(dir, 'nginx.conf'), conf);
  log(`starting nginx on port ${WEB_PORT}`);
  nginxProcess = spawn(env.E2E_NGINX_BIN || 'nginx', ['-p', dir, '-e', join(dir, 'error.log'), '-c', join(dir, 'nginx.conf'), '-g', 'daemon off;'], { stdio: 'inherit' });
  let failure = null;
  nginxProcess.on('error', (error) => (failure = error));
  await until('nginx to answer', async () => {
    if (failure) throw new Error(`nginx did not start: ${failure.message}`);
    if (nginxProcess.exitCode !== null) throw new Error(`nginx exited with code ${nginxProcess.exitCode}`);
    return (await fetch(`http://127.0.0.1:${WEB_PORT}/nginx-health`).catch(() => null))?.ok;
  });
}

async function until(what, read, timeoutMs = 180_000) {
  const stop = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > stop) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function api(method, path, body, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${API_PORT}/api${path}`, {
    method,
    redirect: 'manual',
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status >= 400) throw new Error(`${method} ${path} answered ${res.status}: ${(await res.text()).slice(0, 500)}`);
  const json = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  return { headers: res.headers, data: json?.data ?? json };
}

/** Signs the administrator in (`token`) and stores a provider. */
async function signInAdministrator() {
  const signIn = await api('POST', '/auth/test/login', { email: ADMIN_EMAIL, role: 'admin', displayName: 'Ana Morales' });
  // The token is in the fragment of the callback address (sign-in-redirect.ts)
  token = new URLSearchParams(new URL(signIn.headers.get('location'), BASE_URL).hash.slice(1)).get('token');
  if (!token) throw new Error('the test sign-in did not return a token in the fragment of its callback address');
  // The web app offers the AI steps only when a provider is stored
  if (setup?.ownProviders) return;
  await api('POST', '/llm/providers', { type: 'openai', name: 'Stand-in model', isDefault: true, config: { apiKey: 'sk-stub', model: 'gpt-4o' } });
}

/** The sample warehouse, its semantic model and its ontology, through the product. */
async function installSample() {
  log('installing the sample suite (warehouse, semantic model, ontology)');
  await signInAdministrator();
  await api('POST', `/benchmarks/suites/${SUITE}/install`);
  const detail = await until('the sample suite', async () => {
    const { data } = await api('GET', `/benchmarks/suites/${SUITE}`);
    if (data.state === 'failed') throw new Error(`the sample suite failed: ${JSON.stringify(data.install)}`);
    return ['not_installed', 'installing'].includes(data.state) ? null : data;
  });
  const { connectionId, semanticModelId, ontologyId } = detail.install;
  // Statements on the sample warehouse go through the proxy, so a test can hold them
  await api('PATCH', `/connections/${connectionId}`, { host: '127.0.0.1', port: PROXY_PORT });
  // Generation is refused on a connection that never passed a test
  await api('POST', `/connections/${connectionId}/test`);
  await api('PATCH', `/ontologies/${ontologyId}`, { dataAgentEnabled: true });
  await until('the value index', async () => (await api('GET', `/ontologies/${ontologyId}/values`)).data.refresh?.status !== 'running');

  const { data: questions } = await api('GET', `/benchmarks/suites/${SUITE}/questions`);
  const { data: model } = await api('GET', `/semantic-models/${semanticModelId}`);
  const osi = model.model.semantic_model[0];
  const sub = (id, concepts, questionId) => {
    const q = questions.questions.find((item) => item.id === questionId);
    const datasets = osi.datasets.map((d) => d.name).filter((n) => new RegExp(`\\b${n}\\b`, 'i').test(q.referenceSql));
    const relationships = osi.relationships.filter((r) => datasets.includes(r.from) && datasets.includes(r.to)).map((r) => r.name);
    return { id, text: q.question, concepts, sql: q.referenceSql, datasets, relationships };
  };
  research.subQuestions = [sub('sq1', ['Customer'], 'st_customer_count'), sub('sq2', ['Product', 'Category'], 'j2_products_per_category')];

  const { data: connection } = await api('GET', `/connections/${connectionId}`);
  const { data: ontology } = await api('GET', `/ontologies/${ontologyId}`);
  // A source is `schema.table`, with or without the database in front
  const schema = osi.datasets[0].source.split('.').at(-2);
  return {
    E2E_CONNECTION_NAME: connection.name,
    E2E_DATABASE: connection.databaseName,
    E2E_SCHEMA: schema,
    E2E_SEMANTIC_MODEL_NAME: model.name,
    E2E_SEMANTIC_MODEL_ID: semanticModelId,
    E2E_ONTOLOGY_ID: ontologyId,
    E2E_ONTOLOGY_NAME: ontology.name,
  };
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

function runSpec(sample) {
  const candidates = [env.E2E_PLAYWRIGHT_BIN, join(e2eDir, 'node_modules/.bin/playwright'), join(root, 'node_modules/.bin/playwright')];
  const bin = candidates.find((c) => c && existsSync(c)) ?? 'playwright';
  log(`running the browser tests with ${bin}`);
  return new Promise((done) => {
    const child = spawn(bin, ['test', '-c', 'playwright.long-running.config.ts', ...playwrightArgs], {
      cwd: e2eDir,
      stdio: 'inherit',
      env: {
        ...env,
        NODE_PATH: testPackagePath(bin) ?? env.NODE_PATH ?? '',
        ...sample,
        ...(suite ? { E2E_SPEC: `${suite}.spec.ts` } : {}),
        ...(scripted ? { E2E_QUESTIONS: JSON.stringify(Object.fromEntries(scripted.map((a) => [a.key, a.text]))) } : {}),
        BASE_URL,
        E2E_ADMIN_EMAIL: ADMIN_EMAIL,
        E2E_CONTROL_URL: `http://127.0.0.1:${MODEL_PORT}/control`,
        E2E_OUTPUT_DIR: env.E2E_OUTPUT_DIR || join(work, 'playwright-output'),
        // Chromium cannot use its sandbox as root (a container, CI containers).
        E2E_NO_SANDBOX: typeof process.getuid === 'function' && process.getuid() === 0 ? '1' : env.E2E_NO_SANDBOX || '',
      },
    });
    child.on('exit', (code) => done(code ?? 1));
  });
}

/** Removes what lives outside the throwaway databases: the graphs in Neo4j. */
async function removeGraphs() {
  // A stand-in holds no graph, and would never confirm one as empty
  if (!token || setup?.neo4jStub) return;
  try {
    const { data } = await api('GET', '/ontologies?pageSize=100');
    for (const item of data.items) if (item.status !== 'deleting') await api('DELETE', `/ontologies/${item.id}`);
    await until('the ontologies to be deleted', async () => (await api('GET', '/ontologies')).data.items.length === 0, 60_000);
  } catch (error) {
    log(`graphs not removed: ${error.message}`);
  }
}

async function teardown() {
  stubs?.close(); // releases whatever is still held
  await unlockTable().catch(() => undefined);
  // What a suite made outside the throwaway databases, through the product
  if (token && setup?.cleanup) await setup.cleanup({ api, until }).catch((error) => log(`not cleaned up: ${error.message}`));
  await removeGraphs();
  if (nginxProcess && nginxProcess.exitCode === null) {
    const exited = new Promise((r) => nginxProcess.once('exit', r));
    nginxProcess.kill('SIGQUIT');
    await exited;
  }
  if (webServer) {
    webServer.closeAllConnections();
    webServer.close();
  }
  await stopApi();
  await dropDatabases().catch((error) => log(`could not drop ${DB}: ${error.message}`));
}

let exitCode = 1;
const started = Date.now();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => teardown().finally(() => process.exit(130)));
try {
  buildIfNeeded();
  rmSync(apiLogFile, { force: true }); // appended to from here on, over a restart too
  rmSync(contactedFile, { force: true });
  await prepareDatabase();
  stubs = await startStubs({ modelPort: MODEL_PORT, s3Port: S3_PORT, proxyPort: PROXY_PORT, postgres: pg, research });
  await startApi();
  if (setup?.nginx) {
    await startWeb(STATIC_PORT);
    await startNginx();
  } else await startWeb(WEB_PORT);
  let sample;
  if (setup) {
    await signInAdministrator();
    log(`preparing the data of ${suite}`);
    await withAdminClient((client) => client.query(`CREATE DATABASE "${DATA_DB}"`));
    sample = await withAdminClient((client) => setup.prepare({ api, client, database: DATA_DB, connection: pg, until }), DATA_DB);
  } else sample = await installSample();
  log(`stack ready in ${Math.round((Date.now() - started) / 1000)} s`);
  if (process.argv.includes('--serve')) {
    log(`serving on ${BASE_URL}; ${JSON.stringify(sample)}`);
    await new Promise(() => setInterval(() => undefined, 60_000));
  }
  exitCode = await runSpec(sample);
  if (setup?.modelServers) checkContacted();
  if (stubs.unexpected.length > 0) {
    console.error(`[e2e-long] FAIL: requests the stand-ins did not expect: ${[...new Set(stubs.unexpected)].join('; ')}`);
    exitCode = 1;
  }
} catch (error) {
  console.error(`[e2e-long] ${error.message}`);
  exitCode = 1;
} finally {
  // Checked here too, so a run that stopped early still names the host
  if (refusedHosts().length > 0) {
    console.error(`[e2e-long] FAIL: the API tried to reach outside hosts: ${refusedHosts().join(', ')}`);
    exitCode = 1;
  }
  if (exitCode !== 0 && existsSync(apiLogFile)) {
    console.error(`[e2e-long] API log kept at ${apiLogFile}; its last errors:`);
    const errors = readFileSync(apiLogFile, 'utf8').split('\n').filter((l) => /ERROR|WARN|"level":(50|40)/.test(l));
    console.error(errors.slice(-20).join('\n'));
  }
  await teardown();
  log(`${exitCode === 0 ? 'PASS' : 'FAIL'} in ${Math.round((Date.now() - started) / 1000)} s`);
}
process.exit(exitCode);
