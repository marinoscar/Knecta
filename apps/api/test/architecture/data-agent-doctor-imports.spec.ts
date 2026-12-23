/**
 * OD.17 (#585): the Data Agent reads the Ontology Doctor through
 * DoctorReadService only. The module import provides that service.
 */
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

const ROOT = join(__dirname, '../../src/data-agent');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

/** `file -> imported path` for every import of the Doctor under data-agent/. */
const doctorImports = sources(ROOT).flatMap((file) =>
  [...readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]*ontologies\/doctor[^'"]*)['"]/g)].map(
    (m) => `${relative(ROOT, file)} -> ${m[1].replace(/^(\.\.\/)+/, '')}`,
  ),
);

describe('architecture: what data-agent imports from the Ontology Doctor', () => {
  it('is DoctorReadService, and the module that provides it', () => {
    expect(doctorImports.sort()).toEqual([
      'agent/agent.service.ts -> ontologies/doctor/doctor-read.service',
      'agent/utils/source-changes.ts -> ontologies/doctor/doctor-read.service',
      'data-agent.module.ts -> ontologies/doctor/ontology-doctor.module',
    ]);
  });
});
