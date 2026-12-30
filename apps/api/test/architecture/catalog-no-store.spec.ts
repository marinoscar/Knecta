import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * #1342: nothing of a data source's catalog is kept in PostgreSQL. The catalog
 * code reads Knecta's rows and writes none; what it reads of a warehouse stays
 * in memory (`CatalogListingCache`).
 */
const CATALOG = join(__dirname, '..', '..', 'src', 'catalog');
const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
const files = sourceFiles(CATALOG).map((path) => ({
  path: relative(CATALOG, path).replace(/\\/g, '/'),
  code: readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''),
}));

/** Every use of the Prisma client, as `model.method` or `$method`. */
const uses = (code: string) => [...code.matchAll(/(?<![\/\w])prisma\s*\.\s*(\$?\w+)(?:\s*\.\s*(\w+))?/g)].map(([, a, b]) => (b ? `${a}.${b}` : a));
const READ = /^\w+\.(findMany|findUnique|findFirst|count)$/;

describe('the catalog stores nothing (architecture)', () => {
  it('uses Prisma to read only', () => {
    const found = files.flatMap((f) => uses(f.code).map((use) => ({ path: f.path, use })));
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter(({ use }) => !READ.test(use))).toEqual([]);
  });

  it('gives the Prisma client a name the rule above sees, and passes it to nothing else', () => {
    for (const { code } of files) {
      // Injected only as `prisma`, and never handed on or renamed
      for (const [, name] of code.matchAll(/(\w+)\s*:\s*PrismaService\b/g)) expect(name).toBe('prisma');
      expect(code).not.toMatch(/(?<![\w.])this\.prisma\b(?!\s*\.)/);
    }
  });

  it('finds a write', () => {
    expect(uses('await this.prisma.catalogTable.upsert({})').filter((u) => !READ.test(u))).toEqual(['catalogTable.upsert']);
    expect(uses('await this.prisma.$executeRaw`x`').filter((u) => !READ.test(u))).toEqual(['$executeRaw']);
  });
});
