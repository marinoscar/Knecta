import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import * as ts from 'typescript';

/**
 * #638 (epic #635) invariant: a semantic model reads a list of sources. The
 * pair `connectionId` and `databaseName` on the model (and its `connection`)
 * is deprecated: it holds the first source only, so code that reads it is
 * wrong for a model across connections.
 *
 * - No new code reads the pair from a model. It asks
 *   `SemanticModelSourcesService`. Code written before #638 goes through the
 *   shim `sources/legacy-source.ts` and is listed in LEGACY_READERS with the
 *   issue that moves it. The list only gets shorter: a reader that no longer
 *   uses the shim must be taken off it.
 * - Only `semantic-models/sources/` touches the table `semantic_model_sources`.
 * - Whatever creates a semantic model writes its sources in the same write.
 *
 * The check reads the syntax tree, not the types: it knows a model by the
 * query it came from, by a relation named `semanticModel`, or by the names in
 * MODEL_NAMES.
 */
const SRC = join(__dirname, '../../src');

const LEGACY_READERS: Record<string, string> = {
  'semantic-models/agent-stream.controller.ts': '#644',
  'semantic-models/authoring-tables/authoring-tables.service.ts': '#647',
  'semantic-models/drafts/drafts.service.ts': '#647',
  'semantic-models/elements/element-authoring.service.ts': '#647',
  'semantic-models/elements/element-check.service.ts': '#647',
  'semantic-models/elements/field-remap.service.ts': '#647',
  'semantic-models/elements/metric-recheck.service.ts': '#647',
  'semantic-models/elements/relationship-recheck.service.ts': '#645',
  'semantic-models/interchange/semantic-model-interchange.service.ts': '#647',
  'semantic-models/regeneration/regeneration.service.ts': '#647',
  'semantic-models/time-flags/time-flag-fix.service.ts': '#647',
  'ontologies/doctor/doctor-inputs.service.ts': '#648',
  'ontologies/doctor/doctor-read.service.ts': '#648',
  'ontologies/value-index/value-index.service.ts': '#648',
  'ontologies/verified-queries/verified-queries.service.ts': '#648',
  'data-agent/agent/agent.service.ts': '#649',
  'data-agent/diagnostics/diagnostics.service.ts': '#649',
  'data-agent/feedback/answer-review.service.ts': '#649',
  'benchmarks/own-ontology/own-ontology-suite.service.ts': '#649',
};

/** They take the pair from a legacy reader (inside its inputs), not from the database. */
const LEGACY_DOWNSTREAM: Record<string, string> = {
  'ontologies/doctor/catalog-reader.service.ts': '#648',
  'ontologies/doctor/doctor-pipeline.service.ts': '#648',
};

/** Not readers: the API response, which keeps the pair for one release. */
const RESPONSE_MAPPERS = ['semantic-models/semantic-models.service.ts'];

const SOURCES_FOLDER = 'semantic-models/sources/';
const PAIR = new Set(['connectionId', 'databaseName', 'connection']);
const MODEL_NAMES = new Set(['semanticModel', 'model', 'sm']);
const QUERY = /^(find|create|update|upsert|delete|count|aggregate|groupBy)/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

function parse(text: string): ts.SourceFile {
  return ts.createSourceFile('file.ts', text, ts.ScriptTarget.Latest, true);
}

function visit(node: ts.Node, fn: (n: ts.Node) => void): void {
  fn(node);
  node.forEachChild((child) => visit(child, fn));
}

/** The expression without `await`, `!`, `as` and parentheses. */
function bare(node: ts.Expression): ts.Expression {
  if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)) {
    return bare(node.expression);
  }
  return node;
}

/** `<client>.semanticModel.<query>(...)`: the query method, else null. */
function modelQuery(node: ts.Node): string | null {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return null;
  const { name, expression } = node.expression;
  return ts.isPropertyAccessExpression(expression) && expression.name.text === 'semanticModel' && QUERY.test(name.text) ? name.text : null;
}

const keyOf = (p: ts.ObjectLiteralElementLike) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : '');

function property(object: ts.Expression | undefined, key: string): ts.Expression | undefined {
  if (!object || !ts.isObjectLiteralExpression(object)) return undefined;
  const found = object.properties.find((p) => keyOf(p) === key);
  return found && ts.isPropertyAssignment(found) ? found.initializer : undefined;
}

/** The pair in the `select`, `include` or `where` of a query or relation argument. */
function pairIn(args: ts.Expression | undefined, clauses: string[]): string[] {
  return clauses.flatMap((clause) => {
    const object = property(args, clause);
    if (!object || !ts.isObjectLiteralExpression(object)) return [];
    return object.properties.map(keyOf).filter((k) => PAIR.has(k)).map((k) => `${clause} ${k}`);
  });
}

interface Findings {
  /** The pair read from a model: `model.connectionId`, `const { connectionId } = model`. */
  reads: string[];
  /** The pair asked for in a query on a model, or through a relation to one. */
  queries: string[];
  usesShim: boolean;
  touchesTable: boolean;
  /** `semanticModel.create` calls that write no `sources`. */
  createsWithoutSources: number;
  creates: number;
}

function inspect(text: string): Findings {
  const file = parse(text);
  const out: Findings = { reads: [], queries: [], usesShim: false, touchesTable: false, createsWithoutSources: 0, creates: 0 };

  const models = new Set(MODEL_NAMES);
  visit(file, (n) => {
    if (!ts.isVariableDeclaration(n) || !n.initializer || !ts.isIdentifier(n.name)) return;
    const from = bare(n.initializer);
    if (modelQuery(from) || (ts.isPropertyAccessExpression(from) && from.name.text === 'semanticModel' && !ts.isThis(from.expression))) {
      models.add(n.name.text);
    }
  });
  const isModel = (node: ts.Expression): boolean => {
    const e = bare(node);
    if (ts.isIdentifier(e)) return models.has(e.text);
    return modelQuery(e) !== null || (ts.isPropertyAccessExpression(e) && e.name.text === 'semanticModel');
  };

  visit(file, (n) => {
    if (ts.isPropertyAccessExpression(n)) {
      if (n.name.text === 'semanticModelSource') out.touchesTable = true;
      if (PAIR.has(n.name.text) && isModel(n.expression)) out.reads.push(n.getText(file));
    }
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isObjectBindingPattern(n.name) && isModel(n.initializer)) {
      for (const e of n.name.elements) {
        const key = (e.propertyName ?? e.name).getText(file);
        if (PAIR.has(key)) out.reads.push(`{ ${key} } = ${n.initializer.getText(file)}`);
      }
    }
    const query = modelQuery(n);
    if (query) {
      const [args] = (n as ts.CallExpression).arguments;
      out.queries.push(...pairIn(args, ['select', 'include', 'where']));
      if (query === 'create' || query === 'createMany' || query === 'upsert') {
        out.creates += 1;
        const data = property(args, query === 'upsert' ? 'create' : 'data');
        const named = data && ts.isObjectLiteralExpression(data) && data.properties.some((p) => keyOf(p) === 'sources');
        if (!named) out.createsWithoutSources += 1;
      }
    }
    // A relation to a model: `semanticModel: { select: { connectionId: true } }`
    if (ts.isPropertyAssignment(n) && keyOf(n) === 'semanticModel') out.queries.push(...pairIn(n.initializer, ['select', 'include', 'is']));
    if (ts.isImportDeclaration(n) && /\/legacy-source$/.test((n.moduleSpecifier as ts.StringLiteral).text)) out.usesShim = true;
  });
  return out;
}

const files = new Map(
  sourceFiles(SRC)
    .map((abs) => [relative(SRC, abs).replace(/\\/g, '/'), readFileSync(abs, 'utf8')] as const)
    // Cheap filter before parsing: nothing below can match without one of these words
    .filter(([, text]) => /semanticModel|legacy-source|\b(connectionId|databaseName)\b/.test(text))
    .map(([path, text]) => [path, inspect(text)] as const),
);
const outside = [...files].filter(([path]) => !path.startsWith(SOURCES_FOLDER));

describe('architecture: the sources of a semantic model (#638)', () => {
  it('no code but the named exceptions reads the connection or the database from a model', () => {
    const allowed = (path: string) => path in LEGACY_READERS || path in LEGACY_DOWNSTREAM || RESPONSE_MAPPERS.includes(path);
    const readers = outside.filter(([path, f]) => f.reads.length > 0 && !allowed(path));
    expect(readers.map(([path, f]) => `${path}: ${f.reads.join(', ')}`)).toEqual([]);
  });

  it('every exception downstream of a legacy reader still needs to be one', () => {
    expect(Object.keys(LEGACY_DOWNSTREAM).filter((path) => !files.get(path)?.reads.length)).toEqual([]);
  });

  it('only the named legacy readers use the shim, and each of them still does', () => {
    expect(outside.filter(([, f]) => f.usesShim).map(([path]) => path).sort()).toEqual(Object.keys(LEGACY_READERS).sort());
  });

  it('only the named legacy readers ask a query for the pair', () => {
    const asking = outside.filter(([path, f]) => f.queries.length > 0 && !(path in LEGACY_READERS) && !RESPONSE_MAPPERS.includes(path));
    expect(asking.map(([path, f]) => `${path}: ${f.queries.join(', ')}`)).toEqual([]);
  });

  it('only semantic-models/sources/ touches the table', () => {
    expect(outside.filter(([, f]) => f.touchesTable).map(([path]) => path)).toEqual([]);
    expect(files.get(`${SOURCES_FOLDER}semantic-model-sources.service.ts`)?.touchesTable).toBe(true);
  });

  it('whatever creates a model writes its sources with it', () => {
    const creators = [...files].filter(([, f]) => f.creates > 0);
    expect(creators.map(([path]) => path).sort()).toEqual([
      'benchmarks/suites/suite-install.service.ts',
      'semantic-models/agent/nodes/persist-model.ts',
    ]);
    expect(creators.filter(([, f]) => f.createsWithoutSources > 0).map(([path]) => path)).toEqual([]);
  });

  describe('the check itself', () => {
    it.each([
      ['a relation', 'const id = ontology.semanticModel.connectionId;'],
      ['an optional relation', 'const id = ontology?.semanticModel?.connectionId;'],
      ['a queried row', 'const row = await this.prisma.semanticModel.findUnique({ where: { id } });\nuse(row!.databaseName);'],
      ['a query itself', 'const id = (await prisma.semanticModel.findFirst())?.connectionId;'],
      ['destructuring', 'const { connectionId: c } = ontology.semanticModel;'],
      ['an alias of a relation', 'const m = ontology.semanticModel;\nuse(m.connection.dbType);'],
    ])('finds a read through %s', (_name, text) => {
      expect(inspect(text).reads).toHaveLength(1);
    });

    it.each([
      ['a select', 'prisma.semanticModel.findMany({ select: { connectionId: true } })'],
      ['a filter', 'prisma.semanticModel.count({ where: { connectionId } })'],
      ['a relation', 'prisma.ontology.findUnique({ select: { semanticModel: { select: { databaseName: true } } } })'],
    ])('finds a query through %s', (_name, text) => {
      expect(inspect(text).queries).toHaveLength(1);
    });

    it('leaves other owners of a connection alone', () => {
      const { reads, queries } = inspect('use(install.connectionId, run.databaseName);\nprisma.dataImport.findMany({ where: { connectionId } });');
      expect([...reads, ...queries]).toEqual([]);
    });

    it('finds a create without sources', () => {
      expect(inspect('prisma.semanticModel.create({ data: { name, connectionId } })').createsWithoutSources).toBe(1);
      expect(inspect('prisma.semanticModel.create({ data: { name, sources } })').createsWithoutSources).toBe(0);
    });
  });
});
