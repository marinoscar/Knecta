import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * OD.13 (#581): the code that changes a semantic model or an ontology does not
 * know the Doctor. It announces the change as an event, so nothing under
 * semantic-models/ or ontologies/ (outside ontologies/doctor/) imports
 * ontologies/doctor. Outside it, only AppModule, which registers it, and the
 * files of `OUTSIDE` import it. One exception: `field-dependents.ts` (OD.16,
 * #584) uses the dependency index, a pure function that knows neither a run nor
 * a finding.
 */
const ALLOWED: Readonly<Record<string, string>> = { 'ontologies/field-dependents.ts': 'ontologies/doctor/dependency-index' };
const SRC = join(__dirname, '..', '..', 'src');
const DOCTOR = 'ontologies/doctor/';

interface SourceFile {
  path: string;
  text: string;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') && !path.includes('__tests__') ? [path] : [];
  });
}

const files: SourceFile[] = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));

/** Whether a file has an import, export or require whose path leads into ontologies/doctor/. */
function importsDoctor({ path, text }: SourceFile): boolean {
  const specifiers = [...text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map((m) => m[1]);
  return specifiers.some((specifier) => {
    if (!specifier.startsWith('.') && !specifier.startsWith('@/')) return false;
    const target = specifier.startsWith('@/') ? specifier.slice(2) : join(path, '..', specifier).replace(/\\/g, '/');
    return `${target}/`.startsWith(DOCTOR) && ALLOWED[path] !== target;
  });
}

const findOffenders = (list: SourceFile[]) =>
  list.filter((f) => /^(semantic-models|ontologies)\//.test(f.path) && !f.path.startsWith(DOCTOR) && importsDoctor(f)).map((f) => f.path);

/**
 * Who may import the Doctor from outside it. The Data Agent (OD.17, #585) reads
 * the open breaking findings for its source changes guard: it announces no
 * change, so the rule above does not concern it, and the Doctor does not import
 * its module back. What each of its files may import is checked in
 * data-agent-doctor-imports.spec.ts.
 */
const OUTSIDE: readonly string[] = [
  'app.module.ts',
  // Calls DoctorReadService.openBreakingSubjects
  'data-agent/agent/agent.service.ts',
  // Its result types
  'data-agent/agent/utils/source-changes.ts',
  // Imports the module that provides DoctorReadService
  'data-agent/data-agent.module.ts',
  // Home shows which ontologies need treatment (OD.14, #582): DoctorReadService.needingTreatment
  'home/home.module.ts',
  'home/home.service.ts',
];

const outsideImporters = (list: SourceFile[]) => list.filter((f) => !f.path.startsWith(DOCTOR) && importsDoctor(f)).map((f) => f.path).sort();

describe('a change reaches the Doctor as an event only (architecture)', () => {
  it('nothing under semantic-models/ or ontologies/ imports ontologies/doctor', () => {
    expect(findOffenders(files)).toEqual([]);
  });

  it('only AppModule, home and the source changes guard of the Data Agent import the Doctor from outside it', () => {
    // Exact: a new importer fails, and so does an entry that is no longer needed
    expect(outsideImporters(files)).toEqual(OUTSIDE);
  });

  it('the Doctor does not import the module of the Data Agent', () => {
    const back = files.filter((f) => f.path.startsWith(DOCTOR) && /from\s+['"][^'"]*\/data-agent\/data-agent\.module['"]/.test(f.text));
    expect(back.map((f) => f.path)).toEqual([]);
  });

  it('the outside rule finds any other importer, one of the Data Agent included (self-test)', () => {
    const text = "import { DoctorReadService } from '@/ontologies/doctor/doctor-read.service';";
    const planted = ['data-agent/agent/nodes/planner.node.ts', 'mcp/mcp-tools.service.ts', 'ontologies/doctor/x.ts'].map((path) => ({ path, text }));
    expect(outsideImporters(planted)).toEqual(['data-agent/agent/nodes/planner.node.ts', 'mcp/mcp-tools.service.ts']);
    expect(outsideImporters([...files, ...planted])).not.toEqual(OUTSIDE);
  });

  it('the rule finds an import of the Doctor (self-test)', () => {
    expect(
      findOffenders([
        { path: 'ontologies/ontologies.service.ts', text: "import { DoctorTriggerService } from './doctor/doctor-trigger.service';" },
        { path: 'semantic-models/elements/x.service.ts', text: "import { X } from '../../ontologies/doctor/doctor-run.service';" },
        { path: 'semantic-models/x.module.ts', text: "const m = await import('../ontologies/doctor/ontology-doctor.module');" },
        { path: 'ontologies/other.ts', text: "import { buildDependencyIndex } from './doctor/dependency-index';" },
        { path: 'ontologies/field-dependents.ts', text: "import { buildDependencyIndex } from './doctor/dependency-index';" },
        { path: 'ontologies/fine.ts', text: "import { X } from './doctor-free'; // the doctor listens" },
      ]),
    ).toEqual(['ontologies/ontologies.service.ts', 'semantic-models/elements/x.service.ts', 'semantic-models/x.module.ts', 'ontologies/other.ts']);
  });
});

/**
 * #614: a change that is not announced gets no check-up until the next
 * scheduled one. So every file that raises
 * `modelVersion` also announces the change.
 */
const RAISES: readonly RegExp[] = [
  /\bmodelVersion\s*:\s*\{\s*increment\b/g,
  // `data.modelVersion = (…) + 1`
  /\.modelVersion\s*=(?!=)[^;\n]*\+\s*1\b/g,
  // `const newVersion = existing.modelVersion + 1`, written as `modelVersion: newVersion`
  /\bnewVersion\s*=\s*[\w.]*modelVersion\s*\+\s*1\b/g,
  /\bmodelVersion\s*:\s*[^,;\n{}]*modelVersion\b[^,;\n{}]*\+\s*1\b/g,
];
const ANNOUNCES = /(?<!function )\bannounceModelChange\(/g;
/** Announced by a callback, which `agent/agent.service.ts` passes (checked below). */
const ANNOUNCED_ELSEWHERE: readonly string[] = ['semantic-models/regeneration/persist-regeneration.ts'];
/** A maintenance command: a process of its own, in which nothing listens; it moves values without changing what the model says. */
const NOT_ANNOUNCED: readonly string[] = ['semantic-models/utils/backfill-extensions.ts'];
const SILENT = [...ANNOUNCED_ELSEWHERE, ...NOT_ANNOUNCED];

const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|(?<![:'"`])\/\/.*$/gm, '');

function writers(list: SourceFile[]) {
  return list
    .map((f) => ({
      path: f.path,
      raises: RAISES.reduce((n, pattern) => n + (code(f.text).match(pattern)?.length ?? 0), 0),
      announces: code(f.text).match(ANNOUNCES)?.length ?? 0,
    }))
    .filter((f) => f.raises > 0)
    .sort((a, b) => a.path.localeCompare(b.path));
}

const silent = (list: SourceFile[]) => writers(list).filter((f) => f.announces === 0).map((f) => f.path);

describe('a change of a semantic model is announced (architecture)', () => {
  it('every file that raises modelVersion announces it, with two documented exceptions', () => {
    expect(silent(files)).toEqual(SILENT);
  });

  it('pins the writes and announcements of each file, so that a new writer in a file that announces is looked at', () => {
    // A new row or number: check that the new write is announced after its commit, then update it
    const table = Object.fromEntries(writers(files).map((f) => [f.path.replace('semantic-models/', ''), [f.raises, f.announces]]));
    expect(table).toEqual({
      // The gold model restored, and installed again over an existing one (#1164)
      'benchmarks/suites/suite-install.service.ts': [2, 2],
      // The route, a restore, and a file that joins or leaves (#1337): the context as it is sent, and the one part
      'context/generation-context.service.ts': [2, 4],
      'domains/semantic-model-domains.service.ts': [1, 1],
      'elements/field-remap.service.ts': [1, 1],
      'elements/metric-recheck.service.ts': [1, 1],
      'elements/relationship-recheck.service.ts': [1, 1],
      // Four writes, one of them a helper that two methods use
      'elements/semantic-model-elements.service.ts': [4, 5],
      // #1167: a rejected element, and the properties or domains, stored by `storeDocument`
      'history/element-restore.service.ts': [1, 2],
      'interchange/semantic-model-interchange.service.ts': [1, 1],
      'regeneration/persist-regeneration.ts': [1, 0],
      'semantic-models.service.ts': [2, 1],
      'utils/backfill-extensions.ts': [1, 0],
    });
  });

  it('a regeneration announces its merge through the callback of the agent service', () => {
    const text = (path: string) => code(files.find((f) => f.path === `semantic-models/${path}`)!.text);
    expect(text('agent/agent.service.ts')).toMatch(/buildAgentGraph\([\s\S]*?=>\s*announceModelChange\(this\.events, semanticModelId, userId\)/);
    expect(text('agent/graph.ts')).toMatch(/createRegenerationPersistNode\(prisma, onModelMerged\)/);
    expect(text('regeneration/persist-regeneration.ts')).toMatch(/\bonMerged\?\.\(modelId\)/);
  });

  it.each([
    ['an increment', 'data: { modelVersion: { increment: 1 } }'],
    ['a version set on the data', 'data.modelVersion = (existing.modelVersion || 1) + 1;'],
    ['a new version', 'const newVersion = existing.modelVersion + 1;'],
    ['a sum in the data', 'data: { modelVersion: row.modelVersion + 1 }'],
  ])('finds a writer that forgot to announce: %s (self-test)', (_name, text) => {
    const planted = { path: 'semantic-models/new/x.service.ts', text: `// announceModelChange(a)\n${text}` };
    expect(silent([...files, planted])).toEqual([...SILENT, planted.path].sort());
  });
});
