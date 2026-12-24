/**
 * #736: the rule that a statement reads datasets only, over every statement
 * the built-in suites hold: reference SQL and verified examples. All of it is
 * SQL a person wrote as a right answer over the suite's semantic model, so a
 * refusal is a bug of the rule. No database and no model call.
 */
import { BUILT_IN_PACKS } from '../../../src/benchmarks/packs';
import { loadPack } from '../../../src/benchmarks/suites/suite-registry';
import { packParts } from '../../../src/benchmarks/suites/pack-sources';
import { checkDatasetsOnly, type AllowedTable } from '../../../src/semantic-models/sources/datasets-only';
import { parseDatasetSource } from '../../../src/semantic-models/sources/dataset-source';
import { definitionOf } from '../../../src/semantic-models/elements/element-document';
import { decideQuerySource } from '../../../src/ontologies/verified-queries/verified-query-source';
import { QueryDatasets } from '../../../src/semantic-models/sources/dataset-statement';

interface Statement {
  suite: string;
  id: string;
  sql: string;
}

function suiteOf(key: string) {
  const suite = loadPack(BUILT_IN_PACKS.find((p) => p.key === key)!);
  const model: any = suite.manifest.buildSemanticModel();
  const names = (definitionOf(model)!.datasets as any[]).map((d) => parseDatasetSource(d));
  const databases = [...new Set(names.map((n) => (n.kind === 'table' ? n.database : null)))];
  const sources: any[] = packParts(suite).map((part) => {
    const own = names.find((n) => n.kind === 'table' && n.schema === part.manifest.schemaName);
    return { key: part.key ?? 'main', connectionId: `conn-${part.key ?? 'main'}`, connectionName: 'suite', dbType: 'postgresql', databaseName: own?.kind === 'table' ? own.database : databases[0] };
  });
  const statements: Statement[] = [
    ...Object.entries(suite.referenceSql).map(([id, sql]) => ({ suite: key, id, sql })),
    ...suite.verifiedQueries.map((v: any, i: number) => ({ suite: key, id: `verified-${i}`, sql: v.sql })),
  ];
  return { model, sources, statements };
}

describe('datasets-only rule over the built-in suites (#736)', () => {
  const report: Record<string, { statements: number; passed: number; inconclusive: number; refused: string[] }> = {};

  it.each(BUILT_IN_PACKS.map((p) => p.key))('%s: no reference SQL and no verified example is refused', (key) => {
    const { model, sources, statements } = suiteOf(key);
    const datasets = new QueryDatasets(model, sources);
    const row = (report[key] = { statements: statements.length, passed: 0, inconclusive: 0, refused: [] as string[] });
    for (const { id, sql } of statements) {
      const decision = decideQuerySource(model, sources, sql);
      let check;
      if (decision.status === 'source') {
        check = datasets.checkDatasetsOnly(sql, { connectionId: decision.source.connectionId, databaseName: decision.database })!;
      } else {
        // A reference over both connections of the two-source suite is run by the tests over both sets of tables at once
        expect(sources.length).toBeGreaterThan(1);
        const tables = (definitionOf(model)!.datasets as any[]).flatMap((d): AllowedTable[] => {
          const parsed = parseDatasetSource(d, sources);
          return parsed.kind === 'table' ? [{ dataset: d.name, database: null, schema: parsed.schema, table: parsed.table }] : [];
        });
        check = checkDatasetsOnly(sql, 'postgresql', tables);
      }
      if (check.status === 'refused') row.refused.push(`${id}: ${check.message}`);
      else row[check.status] += 1;
    }
    expect(statements.length).toBeGreaterThan(0);
    expect(row.refused).toEqual([]);
    expect(row.inconclusive).toBe(0);
  });

  afterAll(() => {
    // The figure the pull request states
    process.stdout.write(`${Object.entries(report).map(([k, r]) => `datasets-only ${k}: ${r.refused.length} of ${r.statements} refused, ${r.inconclusive} inconclusive`).join('\n')}\n`);
  });
});
