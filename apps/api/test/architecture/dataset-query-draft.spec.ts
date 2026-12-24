import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * #671 (epic #666; docs/research/datasets-from-a-query.md, section 13): the
 * AI draft of a dataset query is a person's action in the semantic model
 * editor.
 *
 * - No MCP tool and no Data Agent code reaches the draft service, its
 *   controller, its prompt or its catalog code.
 * - Only the draft's own files, its DTO and the semantic models module use
 *   them.
 * - The draft never reads a row or runs a statement: its files call no
 *   query, sample or statistics method of the discovery service.
 * - The draft does not decide whether a query is read-only: it asks the one
 *   decider of #668 (`sources/dataset-query.ts`).
 */
const SRC = join(__dirname, '..', '..', 'src');
const FOLDER = 'semantic-models/dataset-queries/';
const DRAFT_FILE = /^semantic-models\/dataset-queries\/dataset-query-draft\./;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));

const PRIVATE = /dataset-query-draft\.(service|controller|prompt|catalog|types)['"]|\b(DatasetQueryDraftService|DatasetQueryDraftController|buildQueryDraftPrompt)\b/;
const users = () => files.filter((f) => PRIVATE.test(f.text)).map((f) => f.path);

/** Discovery methods that read rows or run SQL on a warehouse. */
const ROW_READS =
  /\b(getSampleData|getColumnStats|getColumnValueOverlap|getDistinctColumnValues|getTopColumnValues|getTopValuesOfColumns|countUniqueColumns|profileColumnStats|runRelationshipProof|executeQuery|validateQuery|runValidatedQuery|describeQuery)\b/;

describe('the dataset query draft is a person\'s action (architecture)', () => {
  const draftFiles = files.filter((f) => DRAFT_FILE.test(f.path));

  it('the draft files exist', () => {
    expect(draftFiles.map((f) => f.path).sort()).toEqual(
      ['catalog', 'controller', 'prompt', 'service', 'types'].map((part) => `${FOLDER}dataset-query-draft.${part}.ts`),
    );
  });

  it('no MCP or Data Agent code reaches it', () => {
    expect(files.some((f) => f.path.startsWith('mcp/'))).toBe(true);
    expect(files.some((f) => f.path.startsWith('data-agent/'))).toBe(true);
    expect(users().filter((p) => p.startsWith('mcp/') || p.startsWith('data-agent/'))).toEqual([]);
  });

  it('only its own files, its DTO and the module use it', () => {
    const outside = users().filter(
      (p) => !DRAFT_FILE.test(p) && p !== 'semantic-models/dto/dataset-query-draft.dto.ts' && p !== 'semantic-models/semantic-models.module.ts',
    );
    expect(outside).toEqual([]);
  });

  it('never reads a row or runs a statement on a warehouse', () => {
    expect(draftFiles.filter((f) => ROW_READS.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('asks the one decider whether a query is read-only', () => {
    const service = draftFiles.find((f) => f.path.endsWith('.service.ts'))!.text;
    expect(service).toMatch(/\banalyzeDatasetQuery\(/);
    expect(draftFiles.filter((f) => /\bvalidateReadOnly\b|read-only-sql['"]/.test(f.text)).map((f) => f.path)).toEqual([]);
  });
});
