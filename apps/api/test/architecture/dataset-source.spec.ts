import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import * as ts from 'typescript';

/**
 * #639 (epic #635) invariant: `semantic-models/sources/dataset-source.ts` is
 * the one place that reads the `source` of a dataset. Before it, about fifteen
 * copies did, and each dropped the database or split a quoted name.
 *
 * - No other file cuts up a `.source`, or declares a parser of one.
 * - A file that splits another dotted text (an element key, a run's table
 *   name, a name in SQL) is listed in OTHER_NAMES with what it splits. An entry
 *   whose file no longer splits anything must be taken off.
 *
 * The check reads the syntax tree, not the types: a `source` first copied to a
 * variable and then split is caught by the second rule.
 */
const SRC = join(__dirname, '../../src');
const HELPER = 'semantic-models/sources/dataset-source.ts';

const OTHER_NAMES: Record<string, string> = {
  'benchmarks/control/schema-dump.ts': 'a table name in CREATE TABLE',
  'benchmarks/generated/semantic-model-score.ts': 'a column reference in an expression',
  'change-history/model-state.ts': 'an element key',
  'data-agent/agent/combine/check-part.ts': 'the schema of a table in a query',
  'data-agent/agent/combine/linked-combine.ts': 'a number',
  'data-agent/agent/evidence/build-evidence.ts': 'a column reference',
  'data-agent/agent/research/tools/submit-checks.ts': 'a dataset.field reference of a declared measure',
  'data-agent/agent/suggestions/follow-ups.ts': 'a column reference',
  'data-agent/agent/utils/model-formats.ts': 'the table name of a result column',
  'data-agent/agent/utils/name-suggestions.ts': 'a name in a warehouse error',
  'data-agent/agent/utils/result-columns.ts': 'a result column',
  'data-agent/agent/utils/statement-fan-out.ts': 'a dataset.field reference of a declared measure',
  'data-agent/diagnostics/error-info.ts': 'an error class',
  'data-imports/data-imports.service.ts': 'a file name',
  'ontologies/business/business-concept-reads.ts': 'a Concept.relationship reference',
  'ontologies/business/business-edit.ts': 'a Concept.relationship reference',
  'ontologies/business/business-validator.ts': 'a dataset.field reference',
  'ontologies/utils/graph-v2.util.ts': 'a name in a metric expression',
  'ontologies/verified-queries/verified-query-match.ts': 'a name in SQL',
  'semantic-models/agent/nodes/verify-model.ts': 'an element key',
  'semantic-models/agent/profile/table-profile.ts': "a table name of the run's selection",
  'semantic-models/authoring-tables/authoring-tables.service.ts': 'the table name of the request',
  'semantic-models/elements/element-document.ts': 'an element key',
  'semantic-models/elements/semantic-model-elements.service.ts': 'an element key',
  'semantic-models/sources/run-selection.ts': "a table name of the run's selection",
  'settings/system-settings/system-settings.service.ts': 'the path of a setting',
};

const PARSER_NAME = /^(schemaTable(Of)?|splitSource|parseSource|sourceParts|sourceNames|databaseOf|modelTableOf)$/;
/** What the helper returns is a list of names, not the text. */
const HELPER_CALL = /^source(Names|Parts)$/;
const CUTS = new Set(['split', 'match', 'matchAll', 'replace', 'replaceAll', 'slice', 'substring', 'indexOf', 'lastIndexOf', 'startsWith', 'endsWith']);
const DOT_CUTS = new Set(['split', 'indexOf', 'lastIndexOf']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

/** The text a call works on is a `.source`, directly or through `trim()`, `toLowerCase()`, `??` and the like. */
function worksOnSource(node: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === 'source' || (ts.isCallExpression(node.parent) && worksOnSource(node.expression));
  if (ts.isCallExpression(node)) {
    if (ts.isIdentifier(node.expression)) return !HELPER_CALL.test(node.expression.text) && node.arguments.some((a) => worksOnSource(a)); // String(ds.source), lc(ds.source)
    return worksOnSource(node.expression);
  }
  if (ts.isBinaryExpression(node)) return worksOnSource(node.left) || worksOnSource(node.right);
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)) return worksOnSource(node.expression);
  return false;
}

interface Usage {
  /** Cuts up a `.source`, or declares a parser of one. */
  parses: string[];
  /** Splits some text on dots. */
  splitsOnDots: boolean;
}

function usageOf(text: string): Usage {
  const file = ts.createSourceFile('file.ts', text, ts.ScriptTarget.Latest, true);
  const usage: Usage = { parses: [], splitsOnDots: false };
  const at = (node: ts.Node) => `line ${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText().split('\n')[0].slice(0, 80)}`;
  const visit = (node: ts.Node): void => {
    const declares =
      (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) ||
      (ts.isVariableDeclaration(node) && !!node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)));
    if (declares && PARSER_NAME.test((node as ts.NamedDeclaration).name?.getText() ?? '')) usage.parses.push(at(node));
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      if (CUTS.has(method) && worksOnSource(node.expression.expression)) usage.parses.push(at(node));
      const [first] = node.arguments;
      const dot = first && ((ts.isStringLiteralLike(first) && first.text === '.') || (ts.isRegularExpressionLiteral(first) && /^\/(\\\.|\[\.\])\/\w*$/.test(first.text)));
      if (DOT_CUTS.has(method) && dot) usage.splitsOnDots = true;
    }
    node.forEachChild(visit);
  };
  visit(file);
  return usage;
}

describe('dataset sources are read in one place (#639)', () => {
  const usages = new Map(
    sourceFiles(SRC).map((path) => [relative(SRC, path).split('\\').join('/'), usageOf(readFileSync(path, 'utf8'))] as const),
  );

  it('no other file parses the source of a dataset', () => {
    const found = [...usages].filter(([file]) => file !== HELPER).flatMap(([file, u]) => u.parses.map((p) => `${file} ${p}`));
    expect(found).toEqual([]);
  });

  it('a file that splits on dots says what it splits', () => {
    const found = [...usages].filter(([file, u]) => u.splitsOnDots && file !== HELPER).map(([file]) => file);
    expect(found.sort()).toEqual(Object.keys(OTHER_NAMES).sort());
  });

  it('the check sees a parser', () => {
    expect(usageOf("const t = ds.source.toLowerCase().split('.').pop();")).toMatchObject({ parses: [expect.any(String)], splitsOnDots: true });
    expect(usageOf("const t = (d.source ?? '').replace(/\"/g, '');").parses).toHaveLength(1);
    expect(usageOf('const hit = lc(ds.source).endsWith(table);').parses).toHaveLength(1);
    expect(usageOf("const parseSource = (s: string) => s;").parses).toHaveLength(1);
    expect(usageOf("const t = text.split(/\\./);").splitsOnDots).toBe(true);
    expect(usageOf("const t = datasetTable(ds); const same = a.source === b.source;")).toEqual({ parses: [], splitsOnDots: false });
  });
});
