import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Epic #108 invariant (DA2.15): a verified query is created or changed only
 * by a signed-in user with ontologies:write. No agent tool, MCP tool, model
 * output or background job creates one.
 *
 * Checked on the source: the service's write methods are called only from
 * VerifiedQueriesController (and the re-validation only from the ontology
 * rebuild), the table is written only by the service, and neither the Data
 * Agent nor the MCP server can reach the service.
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

const SERVICE = 'ontologies/verified-queries/verified-queries.service.ts';
const CONTROLLER = 'ontologies/verified-queries/verified-queries.controller.ts';
const DELETION_ROWS = 'ontologies/deletion/deletion-rows.ts';
const WRITE_METHODS = ['create', 'update', 'delete', 'validate'];
const DEPENDENTS = 'ontologies/field-dependents.ts';
/** Change history (CH.5, #1166) counts the verified queries that use an element; it returns no SQL or question. */
const HISTORY_SERVICE = 'semantic-models/history/semantic-model-history.service.ts';
/** A restore (CH.6, #1167) lists the verified queries that use the element, for the person to look at; it changes none. */
const RESTORE_SERVICE = 'semantic-models/history/element-restore.service.ts';
/** So does a restore of a whole model (CH.7, #1168), for all that goes away or reads other data. */
const MODEL_RESTORE_SERVICE = 'semantic-models/history/model-restore.service.ts';
// Which of those the person reaches (#1379), and the one read of what a changed model takes, for a restore and an import (#1512)
const RESTORE_IMPACT = 'semantic-models/history/restore-impact.ts';
const REMAP_SERVICE = 'semantic-models/elements/field-remap.service.ts';

describe('verified queries: only a user action writes them (architecture)', () => {
  it('only the controller, the grounding service, the ontology rebuild and the module import the service', () => {
    const importers = files
      .filter((f) => f.path !== SERVICE && /verified-queries\.service['"]/.test(f.text))
      .map((f) => f.path)
      .sort();
    expect(importers).toEqual(
      [
        CONTROLLER,
        'ontologies/grounding/grounding.service.ts',
        'ontologies/ontologies.module.ts',
        'ontologies/ontologies.service.ts',
        // Starter questions (DA4.22): reads the active questions only
        'ontologies/suggestions/starter-questions.service.ts',
      ].sort(),
    );
  });

  it('the starter questions service only reads (listActiveQuestions)', () => {
    const text = files.find((f) => f.path === 'ontologies/suggestions/starter-questions.service.ts')!.text;
    const calls = [...text.matchAll(/verifiedQueriesService\??\.(\w+)/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThan(0);
    expect([...new Set(calls)]).toEqual(['listActiveQuestions']);
  });

  it('the grounding service only reads (findSimilar)', () => {
    const text = files.find((f) => f.path === 'ontologies/grounding/grounding.service.ts')!.text;
    const calls = [...text.matchAll(/verifiedQueriesService\??\.(\w+)/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThan(0);
    expect([...new Set(calls)]).toEqual(['findSimilar']);
  });

  it('the ontology service only re-validates on rebuild', () => {
    const text = files.find((f) => f.path === 'ontologies/ontologies.service.ts')!.text;
    const calls = [...new Set([...text.matchAll(/verifiedQueriesService\??\.(\w+)/g)].map((m) => m[1]))];
    expect(calls).toEqual(['revalidateForOntology']);
    // One call, in the full build that a rebuild and a retry from step 1 share
    const fullBuild = text.slice(text.indexOf('async runFullBuild('), text.indexOf('async runRetry('));
    expect(fullBuild).toContain('revalidateForOntology');
    expect(text.match(/\.revalidateForOntology\(/g)).toHaveLength(1);
  });

  it('the write methods are called only from the controller', () => {
    const controller = files.find((f) => f.path === CONTROLLER)!.text;
    for (const m of WRITE_METHODS) expect(controller).toContain(`this.service.${m}(`);
    // Nobody else holds the service under any name and calls a write method on it
    for (const f of files) {
      if (f.path === SERVICE || f.path === CONTROLLER) continue;
      if (!/VerifiedQueriesService/.test(f.text)) continue;
      for (const m of WRITE_METHODS) {
        expect({ file: f.path, call: new RegExp(`verifiedQueriesService\\??\\.${m}\\(`).test(f.text) }).toEqual({ file: f.path, call: false });
      }
    }
  });

  it('only the service writes the data_agent_verified_queries table', () => {
    const writers = files
      .filter((f) => /dataAgentVerifiedQuery\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/.test(f.text))
      .map((f) => f.path);
    // The rows of an ontology that is being deleted go with it (#747); ontology-deletion.spec.ts proves that this file only deletes
    expect(writers.sort()).toEqual([DELETION_ROWS, SERVICE]);
    const raw = files.filter((f) => /data_agent_verified_queries/.test(f.text) && f.path !== SERVICE).map((f) => f.path);
    expect(raw).toEqual([]);
  });

  it('the Data Agent, the MCP server and the jobs cannot reach the service', () => {
    const offending = files
      .filter((f) => /^(data-agent|mcp|oauth|semantic-models|data-imports)\//.test(f.path))
      .filter((f) => /VerifiedQueriesService|dataAgentVerifiedQuery/.test(f.text))
      .map((f) => f.path);
    expect(offending).toEqual([]);
  });

  // OD.16 (#584): the field remap lists the verified queries that need editing. It reads them beside the service.
  it('the field dependents only read, and reach verified queries only as a relation of the ontology read', () => {
    const text = files.find((f) => f.path === DEPENDENTS)!.text;
    const calls = [...text.matchAll(/\bprisma\??\.(\w+)\??\.(\w+)\(/g)].map((m) => `${m[1]}.${m[2]}`);
    expect(calls).toEqual(['ontology.findMany']);
    // No other way to the client: no raw SQL, transaction, delegate passed on or nested write
    expect(text).toContain("prisma: Pick<PrismaService, 'ontology'>");
    // The client is named twice: that parameter and the read above
    expect(text.match(/\bprisma\b(?!\/|\.service)/g)).toHaveLength(2);
    expect(text).not.toMatch(/\$(queryRaw|executeRaw|queryRawUnsafe|executeRawUnsafe|transaction)/);
    expect(text).not.toMatch(/\.(create|createMany|update|updateMany|upsert|deleteMany)\(|dataAgentVerifiedQuery/);
  });

  it('only the field remap, change history and restore services import the field dependents, and only the remap controller and module import that', () => {
    const importersOf = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path).sort();
    expect(importersOf(/\/field-dependents['"]/)).toEqual([REMAP_SERVICE, RESTORE_SERVICE, MODEL_RESTORE_SERVICE, RESTORE_IMPACT, HISTORY_SERVICE]);
    expect(importersOf(/\/field-remap\.service['"]/)).toEqual([
      'semantic-models/elements/field-remap.controller.ts',
      'semantic-models/semantic-models.module.ts',
    ]);
    // So no agent, MCP tool or job can reach it: the module does not export it either
    const mod = files.find((f) => f.path === 'semantic-models/semantic-models.module.ts')!.text;
    expect(mod.slice(mod.indexOf('exports:'))).not.toContain('FieldRemapService');
  });

  it('OntologiesModule does not export the service', () => {
    const mod = files.find((f) => f.path === 'ontologies/ontologies.module.ts')!.text;
    const exportsBlock = mod.slice(mod.indexOf('exports:'));
    expect(exportsBlock).not.toContain('VerifiedQueriesService');
  });
});
