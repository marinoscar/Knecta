import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * CH.5 (#1166): change history holds descriptions, expressions, query text and
 * generation context. It is read through its own web routes only: no MCP tool
 * and no Data Agent code reaches the reads, and they write no audit row.
 */
const SRC = join(__dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));
const naming = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path);

const READS = [
  'change-history/change-reads.ts',
  'change-history/history-read.service.ts',
  'ontologies/business/history/business-history.controller.ts',
  'ontologies/business/history/business-history.service.ts',
  'semantic-models/history/semantic-model-history.controller.ts',
  'semantic-models/history/semantic-model-history.service.ts',
];

describe('Reading change history (architecture)', () => {
  it('MCP, OAuth and the Data Agent do not reach it', () => {
    const outside = /^(mcp|oauth|data-agent)\//;
    const reached = naming(/change-history\/|(semantic-model|business)-history\.|\bchange(Version|Item|Snapshot|Blob)s?\b|\bchange_(versions|items|snapshots|blobs)\b/);
    expect(reached).toEqual(expect.arrayContaining(READS.filter((path) => path !== 'change-history/history-read.service.ts')));
    expect(reached.filter((path) => outside.test(path))).toEqual([]);
  });

  it('only the module and the controller of a layer use its service', () => {
    expect(naming(/\bSemanticModelHistoryService\b/).sort()).toEqual([
      'semantic-models/history/semantic-model-history.controller.ts',
      'semantic-models/history/semantic-model-history.service.ts',
      'semantic-models/semantic-models.module.ts',
    ]);
    expect(naming(/\bBusinessHistoryService\b/).sort()).toEqual([
      'ontologies/business/history/business-history.controller.ts',
      'ontologies/business/history/business-history.service.ts',
      'ontologies/ontologies.module.ts',
    ]);
  });

  it('only the controllers of the two layers name a version, and the name goes into no log and no audit row (CH.9, #1170)', () => {
    expect(naming(/\bHistoryPinsService\b/).sort()).toEqual([
      'change-history/history-pins.service.ts',
      'ontologies/business/history/business-history.controller.ts',
      'ontologies/ontologies.module.ts',
      'semantic-models/history/semantic-model-history.controller.ts',
      'semantic-models/semantic-models.module.ts',
    ]);
    const { text } = files.find((f) => f.path === 'change-history/history-pins.service.ts')!;
    expect(text).not.toMatch(/\bLogger\b|console\./);
    expect(text.match(/\bmeta: \{[^}]*\}/g)).toEqual(['meta: { version }']);
  });

  it('only retention deletes versions, and only its daily task starts it (CH.10, #1171)', () => {
    expect(naming(/\bdeleteVersions\b/).sort()).toEqual(['change-history/change-store.ts', 'change-history/retention/change-history-retention.service.ts']);
    expect(naming(/\bChangeHistoryRetentionService\b/).sort()).toEqual([
      'change-history/change-history.module.ts',
      'change-history/retention/change-history-retention.service.ts',
      'change-history/retention/change-history-retention.task.ts',
    ]);
    const { text } = files.find((f) => f.path === 'change-history/retention/change-history-retention.service.ts')!;
    expect(text).not.toMatch(/error\.(message|stack)/);
    expect(text.match(/\bmeta: \{[^}]*\}/g)).toEqual(['meta: { retentionDays, cutoff, versions, semanticModels, ontologies }']);
  });

  it('writes no audit row, and logs in one place, without a message of an error', () => {
    const reads = files.filter((f) => READS.includes(f.path));
    expect(reads.filter((f) => /auditEvent|AuditService|audit_events/.test(f.text)).map((f) => f.path)).toEqual([]);
    expect(reads.filter((f) => /\bLogger\b|console\./.test(f.text)).map((f) => f.path)).toEqual(['change-history/history-read.service.ts']);
    expect(reads.find((f) => f.path === 'change-history/history-read.service.ts')!.text).not.toMatch(/error\.(message|stack)/);
  });
});
