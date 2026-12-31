import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * #620 (epic #618): a person adds or replaces an element of a semantic model.
 * No MCP tool, agent node or Data Agent code can.
 *
 * Checked on the source: nothing under `mcp/` or `data-agent/` imports the
 * authoring or check service, their controller, or the module files that hold
 * the create and replace code.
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

const PRIVATE = /element-authoring\.(service|controller)['"]|element-check\.service['"]|element-replace['"]|candidate-fragment['"]|\b(ElementAuthoringService|ElementCheckService)\b/;
const users = () => files.filter((f) => PRIVATE.test(f.text)).map((f) => f.path);

/** #670: the check of a query dataset, which runs statements over a person's query. */
const QUERY_CHECK = /dataset-query-check(\.service)?['"]|\bDatasetQueryCheckService\b/;
const QUERY_CHECK_USERS = [
  // #675: the Ontology Doctor's key proof takes the two pure functions of `dataset-query-check.ts` (the key columns and the
  // statements over them) and runs them in the session of a stored dataset; never the service (asserted below)
  'ontologies/doctor/checks/full/query-dataset-proofs.ts',
  'semantic-models/dataset-queries/dataset-query-check.service.ts',
  'semantic-models/dataset-queries/dataset-query-test.service.ts',
  // #673: the result columns of a query dataset, remembered per model version, for "Add from columns", remap and checks
  'semantic-models/elements/dataset-columns.service.ts',
  'semantic-models/elements/element-authoring.controller.ts',
  'semantic-models/elements/element-authoring.service.ts',
  'semantic-models/elements/element-check.service.ts',
  // #673: the route of those columns counts a zero-row run against the limit of the query test
  'semantic-models/elements/field-remap.controller.ts',
  'semantic-models/elements/field-remap.service.ts',
  'semantic-models/semantic-models.module.ts',
];

describe('element authoring is a person\'s action (architecture)', () => {
  it('no MCP or Data Agent code reaches it', () => {
    expect(files.some((f) => f.path.startsWith('mcp/'))).toBe(true);
    expect(files.some((f) => f.path.startsWith('data-agent/'))).toBe(true);
    expect(users().filter((p) => p.startsWith('mcp/') || p.startsWith('data-agent/'))).toEqual([]);
  });

  // The sample data (#1007) makes its model from the file that Knecta ships, when a signed-in administrator installs it
  it('a new model from a file is made by its route, a package import and an install of the sample data only (#958)', () => {
    const found = files.filter((f) => /model-from-file\.service['"]|\bModelFromFileService\b/.test(f.text)).map((f) => f.path);
    expect(found.sort()).toEqual([
      // OSL.11 (#1514): the job of a package import, which a signed-in person starts on their own checked package
      'ontologies/package/ontology-package-import.service.ts',
      'sample-data/sample-data.service.ts',
      // A new model from a workbook (#1263) is a person's action too: the controller passes the call as the job's work
      'semantic-models/document/semantic-model-document.controller.ts',
      'semantic-models/excel/semantic-model-excel.controller.ts',
      'semantic-models/interchange/model-from-file.service.ts',
      'semantic-models/semantic-models.controller.ts',
      'semantic-models/semantic-models.module.ts',
    ]);
  });

  // #1536: a YAML or JSON file is checked and imported in the background by a signed-in person only
  it('a document is checked and imported in the background by its routes only (#1536)', () => {
    const naming = (name: RegExp) => files.filter((f) => name.test(f.text)).map((f) => f.path);
    expect(naming(/\bSemanticModelDocumentImportService\b|\bSemanticModelDocumentNewModelService\b/)).toEqual([
      'semantic-models/document/semantic-model-document-import.service.ts',
      'semantic-models/document/semantic-model-document-new-model.service.ts',
      'semantic-models/document/semantic-model-document.controller.ts',
      'semantic-models/semantic-models.module.ts',
    ]);
  });

  // #1262: a workbook is imported by a signed-in person, through its two routes
  it('a workbook is checked and imported by its routes only (#1262)', () => {
    const found = files.filter((f) => /semantic-model-excel-import\.service['"]|\bSemanticModelExcelImportService\b/.test(f.text)).map((f) => f.path);
    expect(found.sort()).toEqual([
      'semantic-models/excel/semantic-model-excel-import.service.ts',
      'semantic-models/excel/semantic-model-excel.controller.ts',
      'semantic-models/semantic-models.module.ts',
    ]);
    expect(files.filter((f) => /\.importWorkbookDocument\(/.test(f.text)).map((f) => f.path)).toEqual([
      'semantic-models/excel/semantic-model-excel-import.service.ts',
    ]);
  });

  it('only the elements code and its module use it', () => {
    const outside = users().filter((p) => !p.startsWith('semantic-models/elements/') && p !== 'semantic-models/semantic-models.module.ts');
    // #1167: a person's restore goes through the usual create and replace, with their rules and checks (`change-history-restore.spec.ts`)
    // #1262: the workbook overlay renames with the pure planner; it stores nothing, a person's import does
    // #1379: the connection rule compares documents with the pure planner and splice; it writes nothing
    expect(outside).toEqual([
      'semantic-models/access/model-connections.ts',
      'semantic-models/access/model-structure.ts',
      'semantic-models/excel/model-overlay.ts',
      'semantic-models/history/element-restore.service.ts',
    ]);
  });

  it('the query dataset check is used by the authoring routes only (#670)', () => {
    const found = files.filter((f) => QUERY_CHECK.test(f.text)).map((f) => f.path);
    expect(found.filter((p) => p.startsWith('mcp/') || p.startsWith('data-agent/'))).toEqual([]);
    expect(found.sort()).toEqual(QUERY_CHECK_USERS);
    // The service itself stays with the authoring routes
    const service = files.filter((f) => /dataset-query-check\.service['"]|\bDatasetQueryCheckService\b/.test(f.text)).map((f) => f.path);
    expect(service.filter((p) => !p.startsWith('semantic-models/'))).toEqual([]);
  });

  it('a query dataset statement runs only in the session of the query test (#670)', () => {
    // The check service holds no connection of its own: it has the test service and nothing else
    const service = files.find((f) => f.path === 'semantic-models/dataset-queries/dataset-query-check.service.ts')!.text;
    expect(/DiscoveryService|openReadOnlySession|executeQuery|validateQuery|runValidatedQuery/.test(service)).toBe(false);
    expect(/constructor\(private readonly tester: DatasetQueryTestService\) \{\}/.test(service)).toBe(true);
  });
});
