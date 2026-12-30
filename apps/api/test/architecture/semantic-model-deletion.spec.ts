import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * #826: every writer of a semantic model refuses one that is being deleted.
 * This spec lists them all: a transaction that writes a model, its elements,
 * sources, context or runs, or adds an ontology to it, takes the lock of the
 * model first (`deletion/model-deletion-guard.ts`), itself or through
 * `withModelHistory`, whose first statement is that lock. A new writer goes into the
 * list, and a new exception needs its reason. Only a person with
 * semantic_models:delete, or a benchmark suite with its own model, deletes one.
 */
const SRC = join(__dirname, '..', '..', 'src');

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });

const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));
const DIR = 'semantic-models/deletion/';
const matching = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path).sort();
const textOf = (path: string) => files.find((f) => f.path === path)!.text;

const VERB = '(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\\(';
const WRITE = new RegExp(`\\bsemanticModel(Element|Source|ContextPart|Run|SuggestionJob)?\\s*\\.${VERB}|\\bontology\\s*\\.(create|createMany|upsert)\\(`, 'g');

/** Their transactions begin with the lock, and they write nowhere else, except what is said here. */
const LOCKING: Record<string, { outside?: string[] }> = {
  'benchmarks/suites/suite-install.service.ts': {},
  'ontologies/ontologies.service.ts': {},
  'semantic-models/context/context-files.service.ts': {
    // The hourly removal of uploaded files that nobody saved
    outside: ['semanticModelContextPart.deleteMany('],
  },
  'semantic-models/context/generation-context.service.ts': {},
  'semantic-models/domains/semantic-model-domains.service.ts': {},
  'semantic-models/elements/element-authoring.service.ts': {},
  'semantic-models/elements/field-remap.service.ts': {},
  'semantic-models/elements/metric-recheck.service.ts': {},
  'semantic-models/elements/relationship-recheck.service.ts': {},
  'semantic-models/elements/semantic-model-elements.service.ts': {},
  'semantic-models/history/element-restore.service.ts': {},
  'semantic-models/history/model-restore.service.ts': {},
  'semantic-models/interchange/semantic-model-interchange.service.ts': {},
  'semantic-models/regeneration/persist-regeneration.ts': {},
  'semantic-models/runs/semantic-run-jobs.service.ts': {
    // The state of a live run: a model with one is not deleted
    outside: ['semanticModelRun.updateMany(', 'semanticModelRun.updateMany('],
  },
  'semantic-models/semantic-models.service.ts': {},
  'semantic-models/utils/backfill-extensions.ts': {},
};

/** They write without the lock, for the reason given. */
const EXCEPTIONS: Record<string, string> = {
  'access/sharing/item-rows.ts': 'the owner of a model: the row is locked and checked by hand, since the owner is read with it',
  'connections/connection-removal.ts': 'deletes ended runs only',
  'semantic-models/runs/remove-ended-run.ts': 'deletes one ended run, under the lock of the run',
  'semantic-models/agent/nodes/persist-model.ts': 'creates a new model, which nobody can be deleting',
  'semantic-models/agent/run-cancellation.ts': 'changes the state of a live run, and a model with one is not deleted',
  'semantic-models/interchange/model-from-file.service.ts': 'creates a new model, which nobody can be deleting',
  'semantic-models/deletion/model-deletion-rows.ts': 'the deletion',
  'semantic-models/deletion/semantic-model-deletion.store.ts': 'the deletion',
  'semantic-models/suggestions/synonym-jobs.service.ts': 'adds a job under the lock (below); its other writes end, stop or delete one',
  // Parts that no model owns: of a draft, or of a run that has not made its model (#1340)
  'semantic-models/model-drafts/model-drafts.service.ts': 'parts of a draft; a run that starts takes them in the transaction that creates it',
  'semantic-models/context/sections/context-sections.service.ts': 'the sections of a part, made from its text under the lock of the part: nothing is added to one that is gone (#1338)',
  // Helpers that take the client of their caller's transaction
  'semantic-models/context/context-part-rows.ts': 'helper',
  'semantic-models/context/run-context.service.ts': 'helper: the parts of a new run',
  'semantic-models/elements/element-sync.ts': 'helper',
  'semantic-models/elements/rejected-rows.ts': 'helper',
  'semantic-models/elements/generation-elements.ts': 'helper',
  'semantic-models/sources/run-sources.ts': 'helper',
  'semantic-models/sources/source-rows.ts': 'helper',
};
const HELPERS = /\b(syncElements|applyReconcilePlan|writeGenerationRows|addRunSources|addModelSources|clearModelSources|setFirstSource|replaceContextParts|addRunParts)\(\s*(\w+(?:\.\w+)*)/g;

/** The bodies of the transactions of a file, by matching their parentheses. `recorded`: the body is the write that `withModelHistory` runs. */
function transactions(text: string): { start: number; end: number; body: string; recorded: boolean }[] {
  return [...text.matchAll(/(?:\$transaction|\brunBulkTransaction)\((?:this\.prisma, )?async \(tx\) => (withModelHistory\(tx, [^\n]*, async \(\) => )?\{/g)].map((m) => {
    const start = m.index! + m[0].length;
    let depth = 1;
    let end = start;
    while (depth > 0 && end < text.length) {
      if (text[end] === '{') depth++;
      if (text[end] === '}') depth--;
      end++;
    }
    return { start, end, body: text.slice(start, end), recorded: m[1] !== undefined };
  });
}

/** A transaction that begins by creating the model: nobody can be deleting that one. */
const CREATES_MODEL = /^const created = await tx\.semanticModel\.create\(/;

/** The first statement of a transaction, without the comments before it. */
const firstOf = (body: string) => body.replace(/^(\s*\/\/[^\n]*\n)+/, '').trimStart();

describe('deletion of a semantic model (architecture)', () => {
  it('lists every file that writes a model or adds something to it', () => {
    const writers = files.filter((f) => f.text.match(WRITE)).map((f) => f.path);
    expect(writers.sort()).toEqual([...Object.keys(LOCKING), ...Object.keys(EXCEPTIONS)].sort());
  });

  it.each(Object.keys(LOCKING))('%s locks the model first in every transaction', (path) => {
    const text = textOf(path);
    const found = transactions(text);
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBe([...text.matchAll(/\$transaction\(|\brunBulkTransaction\(/g)].length);
    for (const { body, recorded } of found) {
      if (recorded || CREATES_MODEL.test(firstOf(body))) continue;
      expect(firstOf(body)).toMatch(/^(?:if \(data\.semanticModelId\) )?await (lockModelUnlessDeleting\(tx, |holdModelUnlessDeleting\(tx, |this\.(elements\.)?storeDocument\(tx, )/);
    }
  });

  it.each(Object.entries(LOCKING))('%s writes a model in those transactions only', (path, { outside = [] }) => {
    const text = textOf(path);
    const inside = transactions(text);
    const loose = [...text.matchAll(WRITE)].filter((m) => !inside.some((t) => m.index! > t.start && m.index! < t.end));
    // A write with `tx` is in a method that a transaction calls
    expect(loose.filter((m) => !text.slice(0, m.index).endsWith('tx.')).map((m) => m[0])).toEqual(outside);
  });

  it('the document is stored with the lock, for the services that call it', () => {
    const text = textOf('semantic-models/elements/semantic-model-elements.service.ts');
    expect(text).toMatch(/async storeDocument\([^)]*\) \{\s*await lockModelUnlessDeleting\(tx, semanticModelId\);/);
  });

  it('withModelHistory takes the lock before anything else', () => {
    expect(textOf('change-history/model-history.ts')).toMatch(
      /export async function withModelHistory<T>\([^)]*\) => Promise<T>\): Promise<T> \{\s*await lockModelUnlessDeleting\(tx, semanticModelId\);/,
    );
  });

  it('a synonym job is added under the lock of its model', () => {
    const text = textOf('semantic-models/suggestions/synonym-jobs.service.ts');
    const adding = transactions(text).filter(({ body }) => body.includes('semanticModelSuggestionJob.create('));
    expect([...text.matchAll(/semanticModelSuggestionJob\.create\(/g)]).toHaveLength(1);
    expect(adding).toHaveLength(1);
    expect(firstOf(adding[0].body)).toMatch(/^await holdModelUnlessDeleting\(tx, /);
  });

  it('a draft and its context are changed under the lock of the draft (#1340)', () => {
    const context = textOf('semantic-models/context/draft-context.service.ts');
    expect(transactions(context)).toHaveLength(1);
    expect(firstOf(transactions(context)[0].body)).toMatch(/^const last = await lockDraft\(tx, draftId, userId\);/);
    const drafts = textOf('semantic-models/model-drafts/model-drafts.service.ts');
    const bodies = transactions(drafts).map(({ body }) => firstOf(body));
    // The first is the creation, which counts the drafts of the person under a lock of its own
    expect(bodies.map((body) => /^(const last = )?await (lockDraft\(tx, id, userId\)|tx\.\$executeRaw`SELECT pg_advisory_xact_lock)/.test(body))).toEqual([true, true, true]);
    expect(drafts).toMatch(/handOver: async \(tx, runId\) => \{\s*const last = await lockDraft\(tx, id, userId\);/);
  });

  it('the helpers that write rows run in a transaction', () => {
    const loose = files.flatMap((f) =>
      [...f.text.matchAll(HELPERS)].filter(([, , client]) => /prisma/i.test(client)).map(([call]) => `${f.path}: ${call}`),
    );
    expect(loose).toEqual([]);
  });

  it('the maintenance commands leave out a model that is being deleted', () => {
    for (const path of ['semantic-models/utils/backfill-extensions.ts', 'semantic-models/time-flags/time-flag-fix.service.ts']) {
      expect(textOf(path)).toMatch(/semanticModel\.findMany\(\{ where: \{ status: \{ not: 'deleting' \} \}/);
    }
  });

  // A trace needs no lock: one that comes late goes with the model, and after that its foreign key refuses it
  it('only these write a trace of a model', () => {
    expect(matching(/\bllmTrace\.(create|createMany|update|updateMany|upsert)\(/)).toEqual([
      'data-agent/data-agent.service.ts',
      'semantic-models/agent/agent.service.ts',
      'semantic-models/utils/traced-structured-call.ts',
    ]);
  });

  it('the rows file only counts, reads ids and deletes', () => {
    const text = textOf(`${DIR}model-deletion-rows.ts`);
    expect(text).toMatch(/\.deleteMany\(/);
    expect(text).not.toMatch(/\.(create|createMany|update|updateMany|upsert)\(/);
    expect(text).not.toMatch(/\$(queryRaw|executeRaw)/);
  });

  it('only the deletion itself uses the rows file and the store', () => {
    expect(matching(/\/model-deletion-rows['"]/)).toEqual([`${DIR}semantic-model-deletion.service.ts`]);
    expect(matching(/\/semantic-model-deletion\.store['"]/)).toEqual([
      `${DIR}semantic-model-deletion.service.ts`,
      'semantic-models/semantic-models.module.ts',
    ]);
    expect(matching(/\/semantic-model-deletion\.service['"]/)).toEqual([
      'benchmarks/suites/suite-install.service.ts',
      'sample-data/sample-data.service.ts',
      'semantic-models/semantic-models.module.ts',
      'semantic-models/semantic-models.service.ts',
    ]);
  });

  it('a model row is deleted in one place, the end of a deletion', () => {
    expect(matching(/\bsemanticModel\s*\.(delete|deleteMany)\(/)).toEqual([`${DIR}semantic-model-deletion.store.ts`]);
  });

  it('only the removal of a benchmark suite or of the sample data waits for a deletion', () => {
    expect(matching(/\.removeSemanticModelAndWait\(/)).toEqual(['benchmarks/suites/suite-install.service.ts', 'sample-data/sample-data.service.ts']);
  });

  it('no MCP tool and no Data Agent code reaches a deletion', () => {
    const reaches = /semantic-models\/deletion\/|removeSemanticModel|\bsemanticModels(Service)?\.(delete|continueDeletion)\(/;
    const offending = files.filter((f) => /^(mcp|oauth|data-agent)\//.test(f.path) && reaches.test(f.text)).map((f) => f.path);
    expect(offending).toEqual([]);
  });
});
