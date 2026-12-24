import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

/**
 * #674 (epic #666; docs/research/datasets-from-a-query.md, section 14.2)
 * invariants of the ontology and the Data Agent over a query dataset. The
 * `source` of a query dataset is a person's query: it reaches the warehouse,
 * in front of a statement, and nothing else.
 *
 * Under `data-agent/` and `ontologies/`:
 *
 * - No file writes a `.source` into a template (a prompt, a statement, a
 *   message), except the files in SOURCE_WRITERS, each of which says why what
 *   it writes is never a query. A prompt prints a dataset through
 *   `datasetSourceLine` or `datasetSourceLabel` of `utils/dataset-queries.ts`.
 * - No prompt file reads a `.source` at all outside those.
 * - Only the files in EXPANDERS complete a statement with the query of a
 *   dataset, and each does it through `QueryDatasets` of
 *   `semantic-models/sources/dataset-statement.ts`, which checks the query
 *   with the dataset-query rules at that moment. None builds the CTE itself.
 * - The agent hands its graphs the wrapped discovery service, never its own.
 * - The graph writer stores no `source` for a query dataset.
 */
const SRC = join(__dirname, '../../src');
const SCOPE = /^(data-agent|ontologies)\//;
/** The Ontology Doctor reads a query dataset under its own rules (#675, `ontology-doctor.spec.ts`). */
const DOCTOR = 'ontologies/doctor/';

/** Files that put a `.source` into a template, and why it is never the query of a dataset. */
const SOURCE_WRITERS: Record<string, string> = {
  'data-agent/agent/utils/dataset-queries.ts': 'the one place a prompt line of a dataset is written: the source of a table dataset, the relation name of a query dataset',
  'data-agent/agent/prompts/explainer.prompt.ts': 'the source of a table dataset only; a query dataset goes through datasetSourceLabel',
  'data-agent/agent/utils/information.ts': 'the source of a table dataset only; a query dataset is named as built from a query',
  'data-agent/agent/utils/concept-coverage.ts': 'a lookup key of a table dataset, never shown; a query dataset has an empty source',
  'data-agent/agent/research/prompts/report.prompt.ts': 'the source of a definition (semantic model or business ontology), not of a dataset',
  'data-agent/agent/combine/select-shape.ts': 'the key of a step input of the combine, not a dataset source',
  'data-agent/diagnostics/render-markdown.ts': 'the source key of a lineage entry, not a dataset source',
  'ontologies/suggestions/starter-questions.service.ts': 'where a starter question comes from, not a dataset source',
};

/** Files that complete a statement with a dataset query, all through QueryDatasets. */
const EXPANDERS: Record<string, string> = {
  'data-agent/agent/agent.service.ts': 'withQueryDatasets over the discovery service of the run',
  'data-agent/feedback/answer-review.service.ts': 'the corrected SQL of a review, expanded before its dry run',
  'ontologies/sources/load-query-datasets.ts': 'discoveryOverModel and discoveryOverOntology, for verified queries and the own-ontology benchmark',
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
const files = sourceFiles(SRC)
  .map((path) => ({ file: relative(SRC, path).replace(/\\/g, '/'), text: withoutComments(readFileSync(path, 'utf8')) }))
  .filter((f) => SCOPE.test(f.file) && !f.file.startsWith(DOCTOR));
const read = (file: string) => readFileSync(join(SRC, file), 'utf8');

describe('#674: the query of a dataset outside the helpers', () => {
  it('reads files under data-agent/ and ontologies/', () => {
    expect(files.length).toBeGreaterThan(150);
  });

  it('no file writes a .source into a template, except the listed ones', () => {
    const writers = files.filter((f) => /\$\{[^{}]*\.source\b[^{}]*\}/.test(f.text)).map((f) => f.file);
    expect(writers.filter((f) => !(f in SOURCE_WRITERS))).toEqual([]);
    // The list is not a place to park files that no longer need it
    expect(Object.keys(SOURCE_WRITERS).filter((f) => !writers.includes(f))).toEqual([]);
  });

  it('no prompt file reads a .source, except through the helper', () => {
    const prompts = files.filter((f) => /\/prompts\//.test(f.file) && /\.source\b/.test(f.text)).map((f) => f.file);
    expect(prompts.sort()).toEqual(['data-agent/agent/prompts/explainer.prompt.ts', 'data-agent/agent/research/prompts/report.prompt.ts']);
    for (const file of ['router.prompt.ts', 'planner.prompt.ts', 'sql-builder.prompt.ts']) {
      expect(read(`data-agent/agent/prompts/${file}`)).toMatch(/datasetSource(Line|Label)\(/);
    }
    // In the explainer the one read is the branch of a table dataset
    expect(read('data-agent/agent/prompts/explainer.prompt.ts')).toMatch(/sourceKind === 'query' \? datasetSourceLabel\(ds\) : `source: \\`\$\{ds\.source\}\\``/);
  });

  it('only the listed files complete a statement with a dataset query, and none builds the CTE itself', () => {
    const expanders = files.filter((f) => /new QueryDatasets\(|withQueryDatasets\(|\bcheckedDatasetCte\(|\bdatasetCteSql\(|\bdatasetQueryBody\(/.test(f.text));
    expect(expanders.map((f) => f.file).filter((f) => !(f in EXPANDERS))).toEqual([]);
    for (const f of files) {
      expect({ file: f.file, builds: /\b(checkedDatasetCte|datasetCteSql|datasetQueryBody)\(/.test(f.text) }).toEqual({ file: f.file, builds: false });
    }
  });

  it('the agent runs every statement of a graph through the wrapped discovery service', () => {
    const text = withoutComments(read('data-agent/agent/agent.service.ts'));
    // (#676: with the row cap and the time limit of a statement that runs in DuckDB)
    expect(text).toContain('withQueryDatasets(this.discoveryService, queryDatasets, engineOptions)');
    // The one mention of its own service is the wrapping
    expect(text.match(/this\.discoveryService/g)).toHaveLength(1);
  });

  it('the refusal of a dataset query stops the run before the warehouse: validated-query maps it to "cannot answer"', () => {
    const text = read('data-agent/agent/utils/validated-query.ts');
    expect(text.match(/isDatasetStatementRefused\(/g)!.length).toBeGreaterThanOrEqual(2);
    expect(text).toContain('datasetQueryRefusal(');
  });

  it('the graph writer stores no source and no YAML source for a query dataset', () => {
    const text = read('ontologies/utils/graph-payload.util.ts');
    expect(text).toContain("source: query ? '' : dataset.source || ''");
    expect(text).toContain('withoutDatasetQuery(');
  });
});
