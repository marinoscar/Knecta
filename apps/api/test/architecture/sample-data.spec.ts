import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * #1007: the sample data is installed and removed by a signed-in administrator
 * only, and a database that it did not create is never written to or dropped.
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
const textOf = (path: string) => files.find((f) => f.path === path)!.text;
const matching = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path);

describe('sample data (architecture)', () => {
  it('only the application module reaches it: no MCP tool, no Data Agent code, no other job', () => {
    const outside = files.filter((f) => !f.path.startsWith('sample-data/') && /['"][^'"]*sample-data(\/|\.)[^'"]*['"]/.test(f.text));
    expect(outside.filter((f) => /from\s+['"][^'"]*\/sample-data\//.test(f.text)).map((f) => f.path)).toEqual(['app.module.ts']);
  });

  it('only its service opens its database, and writes to it only through what asks first whose it is', () => {
    expect(matching(/new SampleDatabase\(/)).toEqual(['sample-data/sample-data.service.ts']);
    const service = textOf('sample-data/sample-data.service.ts');
    expect(service).not.toMatch(/\.(dropAll|ensureDatabase|ensureReadOnlyRole|grantSelect)\(/);

    const database = textOf('sample-data/sample-database.ts');
    const bodyOf = (name: string) => new RegExp(`\\n  async ${name}\\([\\s\\S]*?\\n  }\\n`).exec(database)![0];
    const before = (name: string, asks: string, writes: string) => {
      const body = bodyOf(name);
      expect({ name, asked: body.indexOf(asks) }).not.toEqual({ name, asked: -1 });
      expect(body.indexOf(asks)).toBeLessThan(body.indexOf(writes));
    };
    before('prepare', 'this.requireOurs(row)', 'this.ensureDatabase(');
    before('prepareLogin', 'this.requireOurs(row)', 'this.createLogin(');
    before('load', 'this.requireOurs(row)', 'DROP SCHEMA');
    before('drop', 'this.inspect(row, true)', 'this.dropAll(ours)');
    expect(database).toContain('row?.databaseOwned && comment === markOf(row)');
  });
});
