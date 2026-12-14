/**
 * Shared helpers for the dev scripts (validate.mjs, run-migrations.mjs).
 * Node built-ins only, so they run before `npm ci`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Root of the checkout this script lives in (the worktree, when run from one). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const COMPOSE_DIR = join(REPO_ROOT, "infra", "compose");
export const ENV_FILE = join(COMPOSE_DIR, ".env");
export const COMPOSE_FILES = ["-f", "base.compose.yml", "-f", "dev.compose.yml"];
export const CONTAINER_SCHEMA = "/app/prisma/schema.prisma";

/** Parse a dotenv file: KEY=VALUE lines, # comments, optional quotes. */
export function parseEnv(text) {
  const env = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, "");
    let value = line.slice(eq + 1).trim();
    const quoted = /^(['"])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2];
    else value = value.replace(/\s+#.*$/, "");
    env[key] = value;
  }
  return env;
}

/** Read infra/compose/.env; null when the file does not exist. */
export function loadComposeEnv(file = ENV_FILE) {
  return existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : null;
}

/** Same rules as apps/api/scripts/prisma-env.js. */
export function buildDatabaseUrl(env) {
  const host = env.POSTGRES_HOST || "localhost";
  const port = env.POSTGRES_PORT || "5432";
  const user = encodeURIComponent(env.POSTGRES_USER || "postgres");
  const password = encodeURIComponent(env.POSTGRES_PASSWORD || "postgres");
  const db = env.POSTGRES_DB || "appdb";
  const ssl = env.POSTGRES_SSL === "true" ? "?sslmode=require" : "";
  return `postgresql://${user}:${password}@${host}:${port}/${db}${ssl}`;
}

/** Hide the password in anything printed. */
export function redactUrl(url) {
  return url.replace(/\/\/([^:/@]+):[^@]*@/, "//$1:***@");
}

/** Run a command, streaming output; returns { ok, code, stdout } (stdout only when capture). */
export function run(cmd, args, { cwd = REPO_ROOT, env, capture = false } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (capture && r.stderr) process.stderr.write(r.stderr);
  return { ok: r.status === 0, code: r.status ?? 1, stdout: r.stdout ?? "" };
}

/** Container id of a dev compose service, or null (no Docker, stack down). */
export function composeContainer(service) {
  const r = spawnSync("docker", ["compose", ...COMPOSE_FILES, "ps", "-q", service], {
    cwd: COMPOSE_DIR,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const id = r.status === 0 ? r.stdout.trim().split(/\s+/)[0] : "";
  return id || null;
}

/** Poll a URL until check(status, body) is true or the timeout passes. */
export async function waitForHttp(url, check, { timeoutMs = 60000, intervalMs = 2000 } = {}) {
  const end = Date.now() + timeoutMs;
  let last = "no response";
  while (Date.now() < end) {
    try {
      const res = await fetch(url);
      const body = await res.text();
      if (check(res.status, body)) return { ok: true, detail: `${res.status}` };
      last = `${res.status} ${body.slice(0, 200)}`;
    } catch (e) {
      last = e.cause?.code || e.message;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { ok: false, detail: last };
}

/** Records step results and prints the summary table. */
export class Steps {
  constructor(title) {
    this.title = title;
    this.rows = [];
  }
  record(name, status, note = "") {
    this.rows.push({ name, status, note });
    console.log(`\n--> ${name}: ${status}${note ? ` (${note})` : ""}\n`);
    return status;
  }
  header(name) {
    console.log(`\n=== ${name} ===`);
  }
  get failed() {
    return this.rows.some((r) => r.status === "FAIL");
  }
  summary() {
    const w = Math.max(22, ...this.rows.map((r) => r.name.length));
    const lines = [
      `=== ${this.title} ===`,
      `| ${"Step".padEnd(w)} | Status | Note`,
      `|${"-".repeat(w + 2)}|--------|------`,
      ...this.rows.map((r) => `| ${r.name.padEnd(w)} | ${r.status.padEnd(6)} | ${r.note}`),
    ];
    console.log("\n" + lines.join("\n"));
    return lines.join("\n");
  }
}

/**
 * Migrations (inside the API container: the DB host resolves only there) and
 * Prisma client generation (on the host; it reads the schema, never connects).
 */
export function migrateAndGenerate(steps, { skipDb = false } = {}) {
  const env = loadComposeEnv();
  const databaseUrl = buildDatabaseUrl(env ?? {});
  if (env) console.log(`DATABASE_URL: ${redactUrl(databaseUrl)}`);
  else console.log(`No ${ENV_FILE}; using defaults for prisma generate`);

  steps.header("Migrations");
  const api = skipDb || !env ? null : composeContainer("api");
  if (skipDb) steps.record("Migrations", "SKIP", "--skip-db");
  else if (!env) steps.record("Migrations", "SKIP", "no infra/compose/.env");
  else if (!api) steps.record("Migrations", "SKIP", "dev API container not running");
  else {
    const r = run(
      "docker",
      ["exec", "-e", `DATABASE_URL=${databaseUrl}`, api, "npx", "prisma", "migrate", "deploy", `--schema=${CONTAINER_SCHEMA}`],
      { capture: true },
    );
    process.stdout.write(r.stdout);
    const applied = (r.stdout.match(/^\s*└─ |^\s*migrations\/\S+/gm) || []).length;
    const note = /No pending migrations/i.test(r.stdout) ? "already current" : `${applied} applied`;
    steps.record("Migrations", r.ok ? "PASS" : "FAIL", r.ok ? note : `exit ${r.code}`);
  }

  steps.header("Prisma Client");
  const g = run("npx", ["prisma", "generate"], { cwd: join(REPO_ROOT, "apps", "api"), env: { DATABASE_URL: databaseUrl } });
  steps.record("Prisma Client", g.ok ? "PASS" : "FAIL", g.ok ? "" : `exit ${g.code}`);
  return { api };
}
