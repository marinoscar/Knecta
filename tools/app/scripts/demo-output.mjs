#!/usr/bin/env node
// Prints every piece of the Knecta CLI look with sample data, for screenshots
// and reviews: the banner, a framed main menu, a header with fields, a table,
// status lines, an error notice and the connection box. Needs no server and
// no Docker; run `npm run build` first.
//
// Colour is on (even when piped) unless NO_COLOR, TERM=dumb or --no-color.
// Set COLUMNS to try other widths: COLUMNS=40 node scripts/demo-output.mjs

import { brandBanner, c, colorBanner, colorEnabled, GLYPHS, setColorEnabled } from '../dist/utils/brand.js';
import * as output from '../dist/utils/output.js';

const argv = process.argv.slice(2);
setColorEnabled(colorEnabled({ isTTY: true }, process.env, argv));
const columns = Number(process.env.COLUMNS) || output.terminalColumns();
const color = colorEnabled({ isTTY: true }, process.env, argv);
const print = (lines) => lines.forEach((line) => console.log(line));

// 1. The banner, at the terminal's width.
console.log('');
print(colorBanner(brandBanner(columns), color, process.env));
console.log('');

// 2. The main menu, framed, with the selection on the first row.
const rows = [
  ['Development', 'start, stop, rebuild'],
  ['Testing', 'run tests, typecheck'],
  ['Database', 'prisma operations'],
  ['Authentication', 'login, logout'],
  ['API', 'users, allowlist, settings'],
  ['Storage', 'upload, download, list'],
  ['Sync folder', 'sync files to cloud'],
  ['Settings', 'API URL, config'],
];
const menu = rows.map(([label, description], i) => {
  const name = `${label.padEnd(16)}${c.dim(description)}`;
  return i === 0 ? c.infoBold(`${GLYPHS.pointer} ${name}`) : `  ${name}`;
});
const bordered = columns >= output.NARROW_COLUMNS;
print(
  output.frameLines(
    'Menu',
    [
      ...colorBanner(brandBanner(bordered ? columns - 6 : columns), color, process.env),
      '',
      c.dim(`Server: http://localhost:8319/api  ${GLYPHS.dot}  ada@example.com`),
      '',
      ...menu,
      `  ${c.dim(GLYPHS.rule.repeat(14))}`,
      '  Exit',
    ],
    ['↑↓ move', 'enter select', 'q quit', 'ctrl-c exit'],
    columns,
  ),
);

// 3. A header with fields.
output.header('Current user');
output.keyValue('Email', 'ada@example.com');
output.keyValue('Name', 'Ada Lovelace');
output.keyValue('Roles', 'Admin, Contributor');
output.keyValue('Status', c.success('active'));

// 4. A table.
output.header('Users');
const widths = [24, 22, 14, 8];
output.tableHeader(['ID', 'Email', 'Roles', 'Active'], widths);
output.tableRow(['7f3c2a10-1b2c-4d5e-9f00', 'ada@example.com', 'Admin', 'yes'], widths);
output.tableRow(['0b9e44d1-6a7b-4c8d-8e11', 'grace@example.com', 'Contributor', 'yes'], widths);
output.tableRow(['c41d9e02-3f4a-4b5c-a722', 'alan@example.com', 'Viewer', 'no'], widths);
output.dim('3 of 3 users');

// 5. Status lines, a step and an error notice.
output.blank();
output.step(1, 'Checking API health');
output.success('Services started!');
output.warn('Warning: the OpenTelemetry stack is not running.');
output.error('API health: NOT responding');
output.blank();
output.notice('Not authenticated', 'Run `app auth login` to sign in.');

// 6. The service URLs and the connection box.
output.printServiceUrls(true);
output.connectionBox({
  source: 'infra/compose/.env',
  host: 'db.internal',
  port: '5432',
  database: 'appdb',
  user: 'postgres',
  password: 'supersecret',
  ssl: false,
  databaseUrl: 'postgresql://postgres:su********@db.internal:5432/appdb',
});
