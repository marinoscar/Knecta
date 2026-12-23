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

// `--screen diagnostics`: only the Data Agent diagnostics screens (list and
// export), drawn by the command's own print functions from sample data.
const screenAt = argv.indexOf('--screen');
if (screenAt !== -1 && argv[screenAt + 1] === 'diagnostics') {
  const { printSummaryPage, reportExport } = await import('../dist/commands/data-agent.js');
  const ontology = '5c1e7a90-2d3f-4b6a-8c11-9e0f4a7b2d55';
  // Chats of María López, Javier Castillo and Lucía Hernández (sample users).
  const maria = 'a3f1c2d4-5b6e-4f70-8a91-b2c3d4e5f601';
  const javier = '7d2b9e10-4c5a-4e8f-9b12-c3d4e5f6a702';
  const lucia = 'e84c0f23-6a7b-4d9c-8e13-d4e5f6a7b803';
  const row = (n, userId, createdAt, rest) => ({
    messageId: `0f9a${n}b21-7c3d-4e5f-a6b7-c8d9e0f1a2b${n}`,
    chatId: `41c7${n}e02-9a8b-4c7d-b6e5-f4a3b2c1d0e${n}`,
    userId,
    createdAt,
    status: 'complete',
    reviewRequested: false,
    ...rest,
  });
  printSummaryPage(
    {
      items: [
        row(1, maria, '2026-12-21T16:42:10.000Z', { mode: 'standard', outcome: 'answer', tier: 'simple', durationMs: 6400, llmCalls: 3, costUsd: 0.0123, rating: 'up', signals: [] }),
        row(2, javier, '2026-12-21T15:07:55.000Z', { mode: 'deep_research', outcome: 'answer', tier: 'research', durationMs: 148200, llmCalls: 27, costUsd: 1.42, rating: null, signals: ['slow_call', 'result_truncated'] }),
        row(3, lucia, '2026-12-21T14:31:02.000Z', { mode: 'standard', outcome: 'cannot_answer', tier: 'analytical', durationMs: 11900, llmCalls: 5, costUsd: 0.0318, rating: 'down', reviewRequested: true, signals: ['cannot_answer', 'guard_fired'] }),
        row(4, maria, '2026-12-21T13:58:40.000Z', { mode: 'standard', outcome: 'clarification', tier: null, durationMs: 2100, llmCalls: 1, costUsd: 0.0041, rating: null, signals: ['clarification_asked'] }),
        row(5, javier, '2026-12-21T11:20:17.000Z', { mode: 'standard', outcome: 'error', status: 'failed', tier: 'analytical', durationMs: 120400, llmCalls: 4, costUsd: null, rating: null, signals: ['llm_retry', 'llm_timeout'] }),
        row(6, lucia, '2026-12-20T22:03:29.000Z', { mode: 'standard', outcome: 'answer', tier: 'analytical', durationMs: 18700, llmCalls: 6, costUsd: 0.0467, rating: 'up', signals: ['repair_used'] }),
      ],
      total: 1284,
      page: 1,
      pageSize: 6,
      totalPages: 214,
    },
    ontology,
  );

  output.header('Export');
  reportExport({
    path: `/home/maria/diagnostics-ontology-${ontology}-shareable.jsonl`,
    bytes: 4812330,
    count: 500,
    total: 1284,
    truncated: true,
  });
  process.exit(0);
}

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
