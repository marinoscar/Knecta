'use strict';
/**
 * The process of one killable DuckDB session (#686), started by
 * `duckdb-process.ts`. It only runs the statements it is sent: what a session
 * is made of (limits, credentials, lock-down, views) stays in `DuckDBSession`.
 *
 * A plain `.js` file on purpose: `node` runs it from `src` (Jest, ts-node) and
 * from `dist` (the build), so it may import nothing written in TypeScript.
 *
 * It writes nothing to a stream: an error of DuckDB can quote SQL or a value.
 */

const { rmSync } = require('fs');

/** The database is kept: the binding closes one that is collected. */
let db;
let conn;
let tempDirectory;

function open(call) {
  let duckdb;
  try {
    duckdb = require('duckdb');
  } catch (error) {
    throw Object.assign(error, { unavailable: true });
  }
  tempDirectory = call.tempDirectory;
  db = new duckdb.Database(':memory:', { temp_directory: tempDirectory });
  conn = db.connect();
}

/** An error as data: the serializer of Node keeps the message only, and callers read DuckDB's own fields too. */
function errorData(error) {
  const fields = {};
  for (const [name, value] of Object.entries(error ?? {})) {
    if (['string', 'number', 'boolean'].includes(typeof value)) fields[name] = value;
  }
  return { message: String(error?.message ?? error), fields };
}

const exec = (sql) => new Promise((resolve, reject) => conn.exec(sql, (error) => (error ? reject(error) : resolve())));
const all = (sql) => new Promise((resolve, reject) => conn.all(sql, (error, rows) => (error ? reject(error) : resolve(rows))));

/** At most `limit` rows of the result stream; the rest is not read. */
async function capped(sql, limit) {
  const rows = [];
  if (limit <= 0) return rows;
  for await (const row of conn.stream(sql)) {
    rows.push(row);
    if (rows.length >= limit) break;
  }
  return rows;
}

/** Column names once and rows as lists: the names are not repeated for each row on the way. */
function table(rows) {
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
  return { columns, rows: rows.map((row) => columns.map((column) => row[column])) };
}

const calls = {
  open,
  exec: ({ sql }) => exec(sql),
  query: async ({ sql }) => table(await all(sql)),
  queryCapped: async ({ sql, limit }) => table(await capped(sql, limit)),
};

process.on('message', async (call) => {
  let answer;
  try {
    answer = { id: call.id, result: await calls[call.op](call) };
  } catch (error) {
    answer = { id: call.id, error: errorData(error) };
  }
  // The callback takes the error of a channel that closed meanwhile
  process.send(answer, () => undefined);
});

// The API process ended, however it ended: a running statement must not outlive it.
// SIGKILL, because `process.exit` waits for the threads of DuckDB.
process.on('disconnect', () => {
  try {
    if (tempDirectory) rmSync(tempDirectory, { recursive: true, force: true });
  } finally {
    process.kill(process.pid, 'SIGKILL');
  }
});
