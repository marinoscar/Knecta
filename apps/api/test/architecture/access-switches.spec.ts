import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * ACC.8 (#1382): the access switches (docs/specs/ACCESS-CONTROL.md,
 * "Switches"). Each is decided at one place, from PostgreSQL, and no MCP or
 * OAuth code reaches a switch or a public link. The access review (ACC.10,
 * #1384) is for administrators in the web application.
 */
const SRC = join(__dirname, '..', '..', 'src');

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });

const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));
const naming = (pattern: RegExp) => files.filter(({ text }) => pattern.test(text)).map(({ path }) => path).sort();

describe('access switches (architecture)', () => {
  it('each switch is asked at one place, through the read that is never kept', () => {
    expect(naming(/\bgetAccessSettings\b/)).toEqual([
      'connections/connection-creation.guard.ts',
      'data-agent/data-agent.service.ts',
      'settings/system-settings/system-settings.service.ts',
    ]);
    expect(naming(/\)\.contributorsCreateConnections\b/)).toEqual(['connections/connection-creation.guard.ts']);
  });

  it('no MCP or OAuth code reaches a switch, a public link or the creation of a connection', () => {
    const names = /\b(getAccessSettings|resolveAccessSettings|publicChatLinks|contributorsCreateConnections|mayCreateConnections|createShare|revokeShare|getSharedChat|dataChatShare|DATA_AGENT_SHARE)\b|data_agent:share/;
    expect(files.some(({ path }) => path.startsWith('mcp/'))).toBe(true);
    expect(naming(names).filter((path) => /^(mcp|oauth)\//.test(path))).toEqual([]);
  });

  it('no MCP, OAuth or Data Agent code, and no job, reaches the access review (#1384)', () => {
    expect(naming(/\bAccessReview(Export)?Service\b/)).toEqual([
      'access/access.module.ts',
      'access/review/access-review-export.service.ts',
      'access/review/access-review.controller.ts',
      'access/review/access-review.service.ts',
    ]);
    expect(naming(/access\/review|\/access-review/).filter((path) => !path.startsWith('access/'))).toEqual([]);
  });
});
