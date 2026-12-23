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
