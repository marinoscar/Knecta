// node --test scripts/lib/
import assert from "node:assert/strict";
import { test } from "node:test";
import { Steps, buildDatabaseUrl, parseEnv, redactUrl } from "./dev-env.mjs";

test("buildDatabaseUrl uses defaults", () => {
  assert.equal(buildDatabaseUrl({}), "postgresql://postgres:postgres@localhost:5432/appdb");
});

test("buildDatabaseUrl encodes the password and adds SSL", () => {
  const url = buildDatabaseUrl({
    POSTGRES_HOST: "dbhost.local",
    POSTGRES_USER: "myuser",
    POSTGRES_PASSWORD: "P@ss!word#$%^&",
    POSTGRES_DB: "mydb",
    POSTGRES_SSL: "true",
  });
  assert.equal(url, "postgresql://myuser:P%40ss!word%23%24%25%5E%26@dbhost.local:5432/mydb?sslmode=require");
  assert.equal(new URL(url).password, "P%40ss!word%23%24%25%5E%26");
  assert.equal(decodeURIComponent(new URL(url).password), "P@ss!word#$%^&");
});

test("buildDatabaseUrl adds SSL only for the string true", () => {
  assert.ok(!buildDatabaseUrl({ POSTGRES_SSL: "false" }).includes("sslmode"));
  assert.ok(!buildDatabaseUrl({ POSTGRES_SSL: "1" }).includes("sslmode"));
});

test("parseEnv handles comments, quotes and export", () => {
  const env = parseEnv(`# c\nA=1\nexport B="two words"\nC='x#y'\nD=val # trailing\n\nBAD\nE=a=b\r\n`);
  assert.deepEqual(env, { A: "1", B: "two words", C: "x#y", D: "val", E: "a=b" });
});

test("redactUrl hides the password", () => {
  assert.equal(redactUrl("postgresql://u:p%40ss@h:5432/d"), "postgresql://u:***@h:5432/d");
});

test("Steps.failed is true only when a step fails", () => {
  const s = new Steps("t");
  const log = console.log;
  console.log = () => {};
  try {
    s.record("a", "PASS");
    s.record("b", "SKIP");
    assert.equal(s.failed, false);
    s.record("c", "FAIL");
    assert.equal(s.failed, true);
  } finally {
    console.log = log;
  }
});
