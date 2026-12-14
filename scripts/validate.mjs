#!/usr/bin/env node
/**
 * Validate the codebase: migrations, Prisma client, typecheck, tests,
 * restart the dev services and check their health, then print a summary.
 *
 *   node scripts/validate.mjs [--skip-db] [--skip-tests] [--skip-services]   (or: npm run validate)
 *
 * The script only reports. Fixing a failure is the caller's job: fix it,
 * re-run, and commit per AGENTS.md. Exit code 1 when any step fails.
 */
import { join } from "node:path";
import { COMPOSE_DIR, COMPOSE_FILES, REPO_ROOT, Steps, composeContainer, migrateAndGenerate, run, waitForHttp } from "./lib/dev-env.mjs";

const KNOWN = ["--skip-db", "--skip-tests", "--skip-services", "--help", "-h"];
const args = new Set(process.argv.slice(2));
const unknown = [...args].filter((a) => !KNOWN.includes(a));
if (args.has("--help") || args.has("-h") || unknown.length) {
  if (unknown.length) console.error(`Unknown option: ${unknown.join(" ")}`);
  console.log("Usage: node scripts/validate.mjs [--skip-db] [--skip-tests] [--skip-services]");
  process.exit(unknown.length ? 2 : 0);
}
const APP_URL = process.env.VALIDATE_APP_URL || "http://localhost:8319";
const steps = new Steps("Validation Summary");

// 1-2. Migrations and Prisma client
migrateAndGenerate(steps, { skipDb: args.has("--skip-db") });

// 3. Typecheck (tsc needs ~5.8 GB for the API, as in CI)
const api = join(REPO_ROOT, "apps", "api");
const web = join(REPO_ROOT, "apps", "web");
const heap = { NODE_OPTIONS: process.env.NODE_OPTIONS || "--max-old-space-size=8192" };
for (const [name, cwd] of [["Typecheck (API)", api], ["Typecheck (Web)", web]]) {
  steps.header(name);
  const r = run("npm", ["run", "typecheck"], { cwd, env: heap });
  steps.record(name, r.ok ? "PASS" : "FAIL", r.ok ? "" : `exit ${r.code}`);
}

// 4. Tests (API: the npm script, never jest directly; Web: single run, not watch)
for (const [name, cwd, script] of [["Tests (API)", api, "test"], ["Tests (Web)", web, "test:run"]]) {
  if (args.has("--skip-tests")) {
    steps.record(name, "SKIP", "--skip-tests");
    continue;
  }
  steps.header(name);
  const r = run("npm", ["run", script], { cwd });
  steps.record(name, r.ok ? "PASS" : "FAIL", r.ok ? "" : `exit ${r.code}`);
}

// 5-6. Restart the dev services and check health
const services = [
  {
    name: "API Service",
    service: "api",
    url: `${APP_URL}/api/health/ready`,
    check: (status, body) => {
      if (status !== 200) return false;
      try {
        return JSON.parse(body).status === "ok";
      } catch {
        return false;
      }
    },
  },
  { name: "Web Service", service: "web", url: `${APP_URL}/`, check: (status) => status === 200 },
];
for (const s of services) {
  if (args.has("--skip-services")) {
    steps.record(s.name, "SKIP", "--skip-services");
    continue;
  }
  if (!composeContainer(s.service)) {
    steps.record(s.name, "SKIP", "dev stack not running");
    continue;
  }
  steps.header(s.name);
  const restart = run("docker", ["compose", ...COMPOSE_FILES, "restart", s.service], { cwd: COMPOSE_DIR });
  const health = restart.ok ? await waitForHttp(s.url, s.check, { timeoutMs: 90000 }) : { ok: false, detail: "restart failed" };
  if (!health.ok) run("docker", ["compose", ...COMPOSE_FILES, "logs", "--tail", "80", s.service], { cwd: COMPOSE_DIR });
  steps.record(s.name, health.ok ? "PASS" : "FAIL", health.ok ? s.url : `${s.url}: ${health.detail}`);
}

steps.summary();
process.exit(steps.failed ? 1 : 0);
