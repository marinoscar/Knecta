import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Epic #1146 (CH.3, #1164): every write of a semantic model stores a version
 * of its history in the same transaction (docs/specs/CHANGE-HISTORY.md, "How
 * a version is recorded"). A version holds the document, the element rows and
 * the generation context of the model, so a write of one of those goes
 * through `withModelHistory` or `recordModelCreated`. A new writer goes into
 * the list; a new exception needs its reason.
 */
const SRC = join(__dirname, '..', '..', 'src');

interface SourceFile {
  path: string;
  text: string;
}

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });

/** Without comments. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|(?<![:'"`])\/\/.*$/gm, '');

const files: SourceFile[] = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: code(readFileSync(path, 'utf8')) }));
const textOf = (path: string) => files.find((f) => f.path === path)!.text;

const VERB = '(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)';
const WRITES = new RegExp(`\\bsemanticModel(?:Element|ContextPart)?\\s*\\.${VERB}\\(`, 'g');
/** Helpers that write element rows, context parts or a proposal with the client of their caller. */
const HELPERS = /(?<!function )\b(?:syncElements|applyReconcilePlan|writeGenerationRows|createFirstRows|keyRejectedDatasets|moveRejectedChildren|renameInProposals|replaceContextParts)\(/g;
const RECORDS = /(?<!function )\b(?:withModelHistory|recordModelCreated)\(/g;
const IMPORTS = /from '[./]*(?:\.\.|\.)\/change-history\/model-history'/;

const matchesOf = (text: string, pattern: RegExp) => [...text.matchAll(pattern)];

/** Every write of these files is recorded, but for those of `outside`, with the reason. */
const RECORDED: Record<string, { outside?: string[] }> = {
  'benchmarks/suites/suite-install.service.ts': {},
  'semantic-models/agent/nodes/persist-model.ts': {},
  'semantic-models/context/generation-context.service.ts': {},
  'semantic-models/domains/semantic-model-domains.service.ts': {},
  'semantic-models/elements/element-authoring.service.ts': {},
  'semantic-models/elements/field-remap.service.ts': {},
  'semantic-models/elements/metric-recheck.service.ts': {},
  'semantic-models/elements/relationship-recheck.service.ts': {},
  'semantic-models/elements/semantic-model-elements.service.ts': {
    // `ensureRows`: the rows of a model older than them, made on the first read. A model with history has its rows: its baseline makes them
    outside: ['createFirstRows('],
  },
  'semantic-models/history/element-restore.service.ts': {},
  'semantic-models/history/model-restore.service.ts': {},
  'semantic-models/interchange/model-from-file.service.ts': {},
  'semantic-models/interchange/semantic-model-interchange.service.ts': {
    // `validate` of the stored model: the result of the check (`spec_*`), which is not in a version
    outside: ['semanticModel.update('],
  },
  'semantic-models/regeneration/persist-regeneration.ts': {},
  'semantic-models/semantic-models.service.ts': {
    // PATCH of the name or the description, which are not in a version
    outside: ['semanticModel.update('],
  },
  'semantic-models/utils/backfill-extensions.ts': {
    // A document that is as it should be: `spec_*` only
    outside: ['semanticModel.update('],
  },
};

/** They write without recording, for the reason given. */
const EXCEPTIONS: Record<string, string> = {
  'access/sharing/item-rows.ts': 'the owner of a model, which is not in a version',
  'change-history/model-history.ts': 'the recorder: makes the missing rows of a model before its baseline',
  'semantic-models/deletion/model-deletion-rows.ts': 'the deletion: the history goes with the model',
  'semantic-models/deletion/semantic-model-deletion.store.ts': 'the deletion: status `deleting`, then the model itself',
  'semantic-models/context/context-files.service.ts': 'uploaded files that are not in the context yet: `GenerationContextService` records the version when one joins it (#1337)',
  // Parts that no model owns are in no version: persist-model records them with the model it creates (#1340)
  'semantic-models/context/draft-context.service.ts': 'the context of a draft',
  'semantic-models/model-drafts/model-drafts.service.ts': 'the context of a draft, and its move to the run that starts from it',
  'semantic-models/context/run-context.service.ts': 'the context of a new run, which has no model yet',
  'semantic-models/context/sections/context-sections.service.ts': 'the sections of a part, made from its text: only the version of the rules that made them, which is not in a version (#1338)',
  // Helpers that write with the client of their caller, whose transaction is recorded (HELPERS above)
  'semantic-models/context/context-part-rows.ts': 'helper',
  'semantic-models/elements/element-sync.ts': 'helper',
  'semantic-models/elements/rejected-rows.ts': 'helper: rejected elements and waiting versions follow a rename',
  'semantic-models/elements/generation-elements.ts': 'helper',
  'semantic-models/sources/run-sources.ts': 'helper',
  'semantic-models/sources/source-rows.ts': 'helper: `connectionId` and `databaseName` of the first source, which are not in a version',
};

const writers = (list: SourceFile[]) => list.filter((f) => matchesOf(f.text, WRITES).length + matchesOf(f.text, HELPERS).length > 0).map((f) => f.path).sort();

/** The parts of a file that a version records: the write of `withModelHistory`, and a transaction with `recordModelCreated`. */
function recordedParts(text: string): { start: number; end: number }[] {
  const opened = matchesOf(text, /(?:withModelHistory\(tx, [^\n]*, async \(\) => |(?:\$transaction|\brunBulkTransaction)\((?:this\.prisma, )?async \(tx\) => )\{/g);
  return opened.flatMap((m) => {
    const start = m.index + m[0].length;
    let depth = 1;
    let end = start;
    while (depth > 0 && end < text.length) {
      if (text[end] === '{') depth++;
      if (text[end] === '}') depth--;
      end++;
    }
    return m[0].startsWith('withModelHistory') || /\brecordModelCreated\(tx, /.test(text.slice(start, end)) ? [{ start, end }] : [];
  });
}

/** The methods and functions of a file that take the client of their caller as `tx`. */
function takingClient(text: string): { name: string; start: number; end: number }[] {
  return matchesOf(text, /(?<=\n)( *)(?:export )?(?:private )?async (?:function )?(\w+)\(\s*tx: [\s\S]*?\n\1\}\n/g).map((m) => ({ name: m[2], start: m.index, end: m.index + m[0].length }));
}

/** The writes outside those parts. One in a function that takes `tx` is as its calls in the same file are. */
function unrecorded(text: string): string[] {
  const parts = recordedParts(text);
  const functions = takingClient(text);
  const recorded = (at: number, seen: readonly string[] = []): boolean => {
    if (parts.some((p) => at > p.start && at < p.end)) return true;
    const within = functions.find((f) => at > f.start && at < f.end);
    if (!within || seen.includes(within.name)) return false;
    const calls = matchesOf(text, new RegExp(`(?<!async |function )\\b${within.name}\\(`, 'g'));
    return calls.length > 0 && calls.every((c) => recorded(c.index, [...seen, within.name]));
  };
  return [...matchesOf(text, WRITES), ...matchesOf(text, HELPERS)]
    .sort((a, b) => a.index - b.index)
    .filter((m) => !recorded(m.index))
    .map((m) => m[0]);
}

describe('the change history of semantic models (architecture)', () => {
  it('lists every file that writes a document, an element row or a context part', () => {
    expect(writers(files)).toEqual([...Object.keys(RECORDED), ...Object.keys(EXCEPTIONS)].sort());
  });

  it.each(Object.entries(RECORDED))('%s records its writes', (path, { outside = [] }) => {
    const text = textOf(path);
    expect(text).toMatch(IMPORTS);
    expect(matchesOf(text, RECORDS).length).toBeGreaterThan(0);
    expect(unrecorded(text)).toEqual(outside);
  });

  it('a write outside a version leaves the document, its number and the rows as they are', () => {
    const interchange = textOf('semantic-models/interchange/semantic-model-interchange.service.ts');
    expect(interchange).toMatch(/await tx\.semanticModel\.update\(\{ where: \{ id \}, data: ossieSpecColumns\(/);
    expect(textOf('semantic-models/utils/backfill-extensions.ts')).toMatch(/semanticModel\.update\(\{ where: \{ id: row\.id \}, data: spec \}\)/);
    // `data` has a document only in the other branch
    expect(textOf('semantic-models/semantic-models.service.ts')).toMatch(/data\.model === undefined\s*\? await commitWithinBudget\(/);
  });

  it('a document is stored for another service only inside a version', () => {
    const outside = files.flatMap((f) => {
      const parts = recordedParts(f.text);
      return matchesOf(f.text, /\bthis\.(?:elements\.)?storeDocument\(/g)
        .filter((m) => !parts.some((p) => m.index > p.start && m.index < p.end))
        .map(() => f.path);
    });
    expect(outside).toEqual([]);
  });

  it('only the change history and the two deletions touch its tables', () => {
    const using = files.filter((f) => /\bchange(?:Version|Item|Blob|Snapshot)\b\s*\./.test(f.text) || /\bchange_(?:versions|items|blobs|snapshots)\b/.test(f.text)).map((f) => f.path);
    const allowed = /^(?:change-history\/|semantic-models\/deletion\/model-deletion-rows\.ts$|ontologies\/deletion\/deletion-rows\.ts$)/;
    expect(using.filter((path) => !allowed.test(path))).toEqual([]);
    expect(using).toContain('change-history/change-store.ts');
  });

  /**
   * One exception (#1209): `insertVersion` stores the items of a version as one JSON
   * parameter, because `createMany` took 1.4 s for 5,000 of them.
   */
  it('no raw SQL writes a model or its history, but the insert of the items of a version', () => {
    const raw = /\b(?:insert\s+into|update|delete\s+from)\s+"?(?:semantic_model(?:s|_elements|_context_parts)|change_(?:versions|items|blobs|snapshots))\b/gi;
    const found = files.flatMap((f) => matchesOf(f.text, raw).map((m) => `${f.path}: ${m[0]}`));
    expect(found).toEqual(['change-history/change-store.ts: INSERT INTO change_items']);
    // Its values are parameters, never a part of the text
    const store = files.find((f) => f.path === 'change-history/change-store.ts')!.text;
    expect(store).not.toMatch(/Unsafe|Prisma\.raw\b/);
    expect(matchesOf(store, /\$(?:executeRaw|queryRaw)\b(?!')/g)).toHaveLength(1);
  });

  describe('finds a new writer that skips the history (self-test)', () => {
    const plant = (text: string): SourceFile => ({ path: 'semantic-models/new/ventas.service.ts', text });

    it.each([
      ['a document', "await tx.semanticModel.update({ where: { id }, data: { model } });"],
      ['element rows', "await this.prisma.semanticModelElement.updateMany({ where, data: { reviewStatus: 'accepted' } });"],
      ['a context part', 'await tx.semanticModelContextPart.deleteMany({ where });'],
      ['rows through a helper', 'await syncElements(tx, id, null, document, options);'],
    ])('%s', (_name, text) => {
      const planted = plant(text);
      expect(writers([...files, planted])).toContain(planted.path);
      expect(writers([...files, planted])).not.toEqual(writers(files));
    });

    it('in a listed file, beside a write that is recorded', () => {
      const good = 'await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, id, meta, async () => {\n  await tx.semanticModel.update({ where: { id }, data });\n}));\n';
      expect(unrecorded(good)).toEqual([]);
      expect(unrecorded(`${good}await this.prisma.$transaction(async (tx) => {\n  await tx.semanticModelElement.deleteMany({ where });\n});`)).toEqual(['semanticModelElement.deleteMany(']);
      expect(unrecorded(`${good}await this.prisma.semanticModel.update({ where, data });`)).toEqual(['semanticModel.update(']);
    });

    it('in a method whose caller does not record', () => {
      const method = '\n  private async save(tx: Tx, id: string): Promise<void> {\n    await tx.semanticModel.update({ where: { id }, data });\n  }\n';
      expect(unrecorded(`${method}await this.prisma.$transaction(async (tx) => {\n  await this.save(tx, id);\n});`)).toEqual(['semanticModel.update(']);
      expect(unrecorded(`${method}await this.prisma.$transaction(async (tx) => withModelHistory(tx, id, meta, async () => {\n  await this.save(tx, id);\n}));`)).toEqual([]);
    });
  });
});
