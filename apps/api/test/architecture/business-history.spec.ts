import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * CH.4 (#1165): no write of a business layer goes past change history.
 *
 * Checked on the source:
 * - only the write service writes the four tables of the layer, with Prisma or
 *   SQL (`business-ontology.spec.ts` names the two exceptions: the deletion of
 *   an ontology, and a flag of the projection that is no part of the layer);
 * - it writes them in `apply` only, `apply` has one caller, and that caller
 *   records the version next, with the same transaction client;
 * - a version of a layer is recorded nowhere else.
 */
const SRC = join(__dirname, '..', '..', 'src');
const SERVICE = 'ontologies/business/business-ontology.service.ts';
const DELETION = 'ontologies/deletion/deletion-rows.ts';
const HISTORY = 'change-history/business-history.ts';

interface SourceFile {
  path: string;
  text: string;
}

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const files: SourceFile[] = sourceFiles(SRC).map((path) => ({
  path: relative(SRC, path).replace(/\\/g, '/'),
  text: withoutComments(readFileSync(path, 'utf8')),
}));

const PRISMA_WRITE =
  /\.\s*(ontologyBusinessModel|ontologyConcept|ontologyConceptRelationship|ontologyConceptMapping)\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\b/;
const SQL_WRITE = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?(ontology_business_models|ontology_concepts|ontology_concept_relationships|ontology_concept_mappings)\b/i;
const PROJECTION_FLAG = /UPDATE ontology_business_models SET projection_stale = \$\{stale\} WHERE ontology_id = \$\{ontologyId\}::uuid/g;
const RECORDED = /await this\.apply\(tx,[^;]*;\s*await recordBusinessWrite\(tx,/;

export const layerWriters = (list: SourceFile[]): string[] =>
  list
    .filter((f) => PRISMA_WRITE.test(f.text) || SQL_WRITE.test(f.text.replace(PROJECTION_FLAG, '')))
    .map((f) => f.path)
    .sort();

/** What is wrong with the write service; empty when every write is recorded. */
export function unrecordedWrites(service: string): string[] {
  const problems: string[] = [];
  const start = service.indexOf('private async apply(');
  const body = service.slice(start, service.indexOf('\n  }\n', start));
  const rest = service.replace(body, '');
  if (start < 0 || !PRISMA_WRITE.test(body)) problems.push('apply does not write the layer');
  if (PRISMA_WRITE.test(rest)) problems.push('a table is written outside apply');
  if ((service.match(/\bthis\.apply\(/g) ?? []).length !== 1) problems.push('apply has not exactly one caller');
  if (!RECORDED.test(service)) problems.push('the caller of apply does not record');
  if (!/from '\.\.\/\.\.\/change-history\/business-history'/.test(service)) problems.push('business-history is not imported');
  return problems;
}

describe('every write of a business layer is recorded (architecture, #1165)', () => {
  const service = files.find((f) => f.path === SERVICE)!.text;

  it('only the write service writes the four tables, besides the deletion of an ontology', () => {
    expect(layerWriters(files)).toEqual([SERVICE, DELETION].sort());
  });

  it('the write service records right after it writes, in the same transaction', () => {
    expect(unrecordedWrites(service)).toEqual([]);
  });

  it('nothing else records a write of a layer', () => {
    const callers = files.filter((f) => /\brecordBusinessWrite\(/.test(f.text)).map((f) => f.path);
    expect(callers.sort()).toEqual([HISTORY, SERVICE]);
  });

  it('business-history logs nothing: its states hold descriptions and expressions', () => {
    expect(files.find((f) => f.path === HISTORY)!.text).not.toMatch(/\blogger\b|\bLogger\b|console\./);
  });

  it('the rules fail when they are broken (self-test)', () => {
    expect(
      layerWriters([
        { path: 'a.ts', text: 'await tx.ontologyConcept.update({ where, data });' },
        { path: 'b.ts', text: 'await db.$executeRaw`DELETE FROM ontology_concept_mappings WHERE id = ${id}`;' },
        { path: 'c.ts', text: 'await this.prisma.ontologyConcept.findMany({ where });' },
      ]),
    ).toEqual(['a.ts', 'b.ts']);
    expect(unrecordedWrites(service.replace(/await recordBusinessWrite\(tx,[^;]*;/, ''))).toEqual(['the caller of apply does not record']);
    expect(unrecordedWrites(`${service}\nawait tx.ontologyConcept.deleteMany({ where });`)).toEqual(['a table is written outside apply']);
    expect(unrecordedWrites(`${service}\nawait this.apply(tx, id, layer, m, diff, options);`)).toEqual(['apply has not exactly one caller']);
  });
});
