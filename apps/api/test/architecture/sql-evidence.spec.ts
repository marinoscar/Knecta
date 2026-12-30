import { readdirSync, readFileSync, statSync } from 'fs';
import { dirname, join, relative, resolve } from 'path';

/**
 * #1346: evidence from SQL. Only `semantic-models/evidence/` writes its two
 * tables (the deletion paths ask it), no MCP tool, OAuth code or Data Agent
 * code reaches it, and it reaches no Data Agent code itself.
 */
const SRC = join(__dirname, '..', '..', 'src');
const EVIDENCE = 'semantic-models/evidence/';

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });

const files = sourceFiles(SRC).map((path) => {
  const text = readFileSync(path, 'utf8');
  const imports = [...text.matchAll(/(?:from\s+|import\(\s*|require\(\s*)'(\.[^']*)'/g)].map((m) => relative(SRC, resolve(dirname(path), m[1])).replace(/\\/g, '/'));
  return { path: relative(SRC, path).replace(/\\/g, '/'), text, imports };
});
const under = (...folders: string[]) => files.filter((f) => folders.some((folder) => f.path.startsWith(folder)));
const importing = (from: typeof files, target: string) => from.flatMap((f) => f.imports.filter((i) => `${i}/`.startsWith(target)).map((i) => `${f.path} -> ${i}`));

describe('evidence from SQL', () => {
  it('is written only by its own folder', () => {
    const write = /\bsemanticModelEvidence(Claim|Read)\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\s*\(/;
    const raw = /(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(\s+TABLE)?)\s+"?semantic_model_evidence_/i;

    const writers = files.filter((f) => write.test(f.text) || raw.test(f.text)).map((f) => f.path);

    expect(writers.filter((path) => !path.startsWith(EVIDENCE))).toEqual([]);
    expect(writers.sort()).toEqual([`${EVIDENCE}evidence-rows.ts`, `${EVIDENCE}evidence-store.ts`]);
  });

  it('names no delegate outside its folder, so that none can be written under another name', () => {
    expect(files.filter((f) => !f.path.startsWith(EVIDENCE) && /semanticModelEvidence(Claim|Read)|semantic_model_evidence_/.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('is not reached by MCP, OAuth or the Data Agent', () => {
    const readers = under('mcp/', 'oauth/', 'data-agent/');
    expect(readers.length).toBeGreaterThan(0);

    expect(importing(readers, EVIDENCE)).toEqual([]);
    expect(readers.filter((f) => f.text.includes('EvidenceStore')).map((f) => f.path)).toEqual([]);
  });

  it('has view definitions read by a generation run alone, and by no MCP, OAuth or Data Agent code (#1347)', () => {
    const callers = files.filter((f) => f.text.includes('listViewDefinitions')).map((f) => f.path);

    expect(callers.filter((path) => !/^(connections\/drivers\/|discovery\/discovery\.service\.ts$|semantic-models\/evidence\/|semantic-models\/agent\/nodes\/collect-evidence\.ts$)/.test(path))).toEqual([]);
    expect(importing(under('mcp/', 'oauth/', 'data-agent/'), 'semantic-models/agent/nodes/collect-evidence/')).toEqual([]);
    expect(importing(under('mcp/', 'oauth/', 'data-agent/'), 'semantic-models/context/run-context.service/')).toEqual([]);
  });

  it('has the query history read by a generation run, the usage of the catalog and the switch of a connection alone (#1349)', () => {
    const callers = files.filter((f) => /\b(readQueryHistory|countQueryHistory|queryHistoryAccess)\b/.test(f.text)).map((f) => f.path);

    expect(callers.filter((path) => !path.startsWith('connections/drivers/')).sort()).toEqual([
      'catalog/catalog-usage.service.ts',
      'connections/query-history/query-history.service.ts',
      'discovery/discovery.service.ts',
      'semantic-models/agent/nodes/collect-evidence.ts',
      `${EVIDENCE}collect-history.ts`,
    ]);
    for (const target of ['connections/query-history/', 'catalog/catalog-usage.service/', 'connections/drivers/snowflake-query-history/']) {
      expect(importing(under('mcp/', 'oauth/', 'data-agent/'), target)).toEqual([]);
    }
  });

  it('has the usage of the catalog write nothing, and the login hash made in the driver alone (#1349)', () => {
    expect(files.find((f) => f.path === 'catalog/catalog-usage.service.ts')!.text).not.toMatch(/\bprisma\b/i);
    expect(files.filter((f) => f.imports.some((i) => i.endsWith('drivers/login-hash'))).map((f) => f.path)).toEqual(['connections/drivers/snowflake.driver.ts']);
    expect(under('connections/drivers/snowflake-query-history').filter((f) => /\bLogger\b|\bconsole\./.test(f.text))).toEqual([]);
  });

  it('reaches no Data Agent code, and neither does the shared SQL parsing', () => {
    const neutral = under(EVIDENCE, 'common/sql/');
    expect(neutral.length).toBeGreaterThan(0);

    expect(importing(neutral, 'data-agent/')).toEqual([]);
  });

  it('logs nothing: a claim and a statement are content', () => {
    expect(under(EVIDENCE, 'common/sql/').filter((f) => /\bLogger\b|\bconsole\./.test(f.text)).map((f) => f.path)).toEqual([]);
  });
});
