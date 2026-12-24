// node --test scripts/lib/
// Runs the real script with a stand-in for `docker`: what it refuses, and what it passes on.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../clean-orphan-graphs.mjs", import.meta.url));
const bin = mkdtempSync(join(tmpdir(), "orphan-graphs-"));
const calls = join(bin, "calls.txt");
// `docker compose ... ps -q api` answers a container id; `docker exec` is recorded
writeFileSync(
  join(bin, "docker"),
  `#!/bin/sh\nif [ "$1" = compose ]; then echo abc123; exit 0; fi\necho "$@" >> "${calls}"\nexit "$EXEC_EXIT"\n`,
);
chmodSync(join(bin, "docker"), 0o755);
beforeEach(() => rmSync(calls, { force: true }));
after(() => rmSync(bin, { recursive: true, force: true }));

const runScript = (args, exit = 0) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, EXEC_EXIT: String(exit) },
  });
const skip = process.platform === "win32" ? "the stand-in is a shell script" : false;

test("the help names the danger of a shared Neo4j and runs nothing", { skip }, () => {
  const r = runScript(["--help"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /another Knecta deployment uses the same Neo4j/);
  assert.equal(existsSync(calls), false);
});

test("without --dry-run or --yes, with both, or with a mistyped flag it runs nothing", { skip }, () => {
  for (const args of [[], ["--allow-empty"], ["--dry-run", "--yes"], ["--dryrun"], ["--yes", "--dryrun"], ["--yes", "; ls"]]) {
    const r = runScript(args);
    assert.equal(r.status, 1, JSON.stringify(args));
    assert.match(r.stderr, /Usage:/);
  }
  assert.equal(existsSync(calls), false);
});

test("passes the flags on to the command in the API container", { skip }, () => {
  assert.equal(runScript(["--dry-run"]).status, 0);
  assert.equal(runScript(["--yes", "--allow-empty"]).status, 0);
  assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), [
    "exec abc123 npm run ontologies:clean-orphan-graphs -- --dry-run",
    "exec abc123 npm run ontologies:clean-orphan-graphs -- --yes --allow-empty",
  ]);
});

test("a failed command makes the script exit 1", { skip }, () => {
  assert.equal(runScript(["--yes"], 3).status, 1);
});
