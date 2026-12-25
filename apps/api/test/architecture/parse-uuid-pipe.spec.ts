import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/** #876: only the pipe of `common/pipes` names the path id that is not a UUID, so nothing else uses Nest's. */
const SRC = join(__dirname, '..', '..', 'src');
const PIPE = 'common/pipes/parse-uuid.pipe.ts';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

/** The names taken from `@nestjs/common`, or the whole of it (`* as`). */
const NEST_IMPORTS = /import\s+(?:type\s+)?(\{[^}]*\}|\*\s+as\s+\w+)\s+from\s+['"]@nestjs\/common['"]/g;
const usesNestPipe = (text: string) =>
  [...text.matchAll(NEST_IMPORTS)].some(([, names]) => names.startsWith('*') || /\bParseUUIDPipe\b/.test(names));

describe('the UUID pipe (architecture)', () => {
  const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));

  it('recognises an import of the one of Nest', () => {
    expect(usesNestPipe("import {\n  Get,\n  ParseUUIDPipe,\n} from '@nestjs/common';")).toBe(true);
    expect(usesNestPipe("import { Get } from '@nestjs/common';\nimport { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';")).toBe(false);
  });

  it('is the one of common/pipes everywhere', () => {
    expect(files.filter(({ text }) => usesNestPipe(text)).map(({ path }) => path)).toEqual([PIPE]);
    expect(files.filter(({ text }) => text.includes('common/pipes/parse-uuid.pipe')).length).toBeGreaterThan(30);
  });
});
