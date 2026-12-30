import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * ACC.5 (#1379): "Can edit" on a semantic model does not open its connection
 * (docs/specs/ACCESS-CONTROL.md, "The connection rule"). Every write of a
 * model is judged by the connections of its person, inside its transaction
 * (`ModelConnections.guard`), and everything that reads the data source asks
 * first. A write that is not judged says why, and is listed here.
 */
const SRC = join(__dirname, '..', '..', 'src');

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });

/** Without comments. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|(?<![:'"`])\/\/.*$/gm, '');
const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: code(readFileSync(path, 'utf8')) }));

/** Writes that are not judged, by file, with how many of each. */
const UNGUARDED: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  // An administrator installs, reloads and restores a benchmark suite
  'benchmarks/suites/suite-install.service.ts': { system: 2 },
  'semantic-models/context/generation-context.service.ts': { context: 3 },
  // Accept and reject, one or many, and deleting rejected ones; the synonym clean-up of the start-up
  'semantic-models/elements/semantic-model-elements.service.ts': { review: 2, system: 1 },
  // The person of a regeneration may use every connection of the model when it starts
  'semantic-models/regeneration/persist-regeneration.ts': { at_start: 1 },
  'semantic-models/utils/backfill-extensions.ts': { system: 1 },
};

/** What reads a data source for a person, and so asks `ModelConnections` first. */
const READS_FOR_A_PERSON = [
  'semantic-models/authoring-tables/authoring-tables.service.ts',
  'semantic-models/context/context-impact.service.ts',
  'semantic-models/context/model-context.service.ts',
  'semantic-models/dataset-queries/dataset-query-draft.service.ts',
  'semantic-models/dataset-queries/dataset-query-test.service.ts',
  'semantic-models/elements/dataset-columns.service.ts',
  'semantic-models/elements/element-check.service.ts',
  'semantic-models/elements/field-remap.service.ts',
  'semantic-models/elements/metric-recheck.service.ts',
  'semantic-models/elements/relationship-recheck.service.ts',
  'semantic-models/interchange/semantic-model-interchange.service.ts',
  'semantic-models/regeneration/regeneration.service.ts',
  'semantic-models/semantic-models.service.ts',
];

/** Services that hold the data sources and have no person of their own, each with the reason. */
const READS_WITHOUT_A_PERSON: Readonly<Record<string, string>> = {
  'semantic-models/agent/agent.service.ts': 'the generation run: checked when it starts',
  'semantic-models/context/schema-tables.service.ts': 'lists the schemas its callers may read',
  'semantic-models/time-flags/time-flag-fix.service.ts': 'a script of the operator',
};

describe('access to semantic models (architecture)', () => {
  it('only the listed writes are not judged by the connections of the person', () => {
    const found = Object.fromEntries(
      files.flatMap(({ path, text }) => {
        const markers = [...text.matchAll(/\bguard: '(\w+)'/g)].map((m) => m[1]);
        const count: Record<string, number> = {};
        for (const marker of markers) count[marker] = (count[marker] ?? 0) + 1;
        return markers.length > 0 ? [[path, count]] : [];
      }),
    );
    expect(found).toEqual(UNGUARDED);
  });

  it('every service that holds the data sources asks for the connections first, or says why not', () => {
    const holds = files.filter(({ path, text }) => path.startsWith('semantic-models/') && /private readonly discovery\??: DiscoveryService/.test(text));
    const asks = holds.filter(({ text }) => /\bthis\.connections\.(assertMay\w+|missing\w+|guard)\(/.test(text)).map(({ path }) => path);
    const missing = holds.map(({ path }) => path).filter((path) => !asks.includes(path) && !(path in READS_WITHOUT_A_PERSON));
    expect(missing).toEqual([]);
    const listed = READS_FOR_A_PERSON.filter((path) => !/\bthis\.connections\.\w+\(/.test(files.find((f) => f.path === path)?.text ?? ''));
    expect(listed).toEqual([]);
    expect(asks.filter((path) => !READS_FOR_A_PERSON.includes(path))).toEqual([]);
  });

  it('nothing but the semantic models asks for the connections of a model', () => {
    expect(files.filter(({ path, text }) => !path.startsWith('semantic-models/') && /\bnew ModelConnections\(|: ModelConnections\b/.test(text)).map(({ path }) => path)).toEqual([]);
  });
});
