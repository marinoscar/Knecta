import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * OSL.11 (#1514): a package is imported by a signed-in person. No MCP tool, no
 * OAuth route and no Data Agent code reaches it, and its job reaches no write
 * service of the business layer: its controller gives it the writes.
 */
const SRC = join(__dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));
const PRIVATE = /ontology-package-import\.(service|controller|job)['"]|\b(OntologyPackageImportService|PackageImportJobs)\b/;
const users = () => files.filter((f) => PRIVATE.test(f.text)).map((f) => f.path);

describe('a package import is a person\'s action (architecture)', () => {
  it('is reached by its own module only', () => {
    expect(users().sort()).toEqual([
      'ontologies/ontologies.module.ts',
      'ontologies/package/ontology-package-import.controller.ts',
      'ontologies/package/ontology-package-import.job.ts',
      'ontologies/package/ontology-package-import.service.ts',
      'ontologies/package/ontology-package-import.task.ts',
    ]);
  });

  it('no MCP, OAuth or Data Agent code is among them', () => {
    for (const area of ['mcp/', 'oauth/', 'data-agent/']) {
      expect(files.some((f) => f.path.startsWith(area))).toBe(true);
      expect(users().filter((p) => p.startsWith(area))).toEqual([]);
    }
  });

  it('the job reaches no write service of the business layer', () => {
    const service = files.find((f) => f.path === 'ontologies/package/ontology-package-import.service.ts')!;
    expect(service.text).not.toMatch(/business-ontology\.service|BusinessOntologyService/);
  });

  it('a list or a view never reads the file', () => {
    const readers = files.filter((f) => /ontologyPackageImport\b/.test(f.text) && /file: true/.test(f.text)).map((f) => f.path);
    expect(readers).toEqual(['ontologies/package/ontology-package-import.service.ts']);
    expect(files.find((f) => f.path === readers[0])!.text.match(/file: true/g)).toHaveLength(1);
  });
});
