import { describe, expect, it } from '@jest/globals';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative, sep } from 'path';
import { fileURLToPath } from 'url';
import ts from 'typescript';

/**
 * Only utils/time.ts formats a date (TZ.11, #1161); lib/token-budget.ts keeps
 * its "12:00 AM UTC". `toLocaleString` of a number is allowed, which is why the
 * sources are type-checked rather than searched.
 */

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const ALLOWED = ['utils/time.ts', 'lib/token-budget.ts'];
const DATE_ONLY = ['toLocaleDateString', 'toLocaleTimeString'];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

/** `file:line what` for every date formatting in the files. */
function dateFormatting(files: string[]): string[] {
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
  });
  const checker = program.getTypeChecker();
  const isNumber = (type: ts.Type): boolean =>
    type.isUnion() ? type.types.every(isNumber) : (type.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike)) !== 0;

  const found: string[] = [];
  for (const file of files) {
    const source = program.getSourceFile(file)!;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) {
        const name = node.name.text;
        const what =
          DATE_ONLY.includes(name)
            ? name
            : name === 'DateTimeFormat' && node.expression.getText(source) === 'Intl'
              ? 'Intl.DateTimeFormat'
              : name === 'toLocaleString' && !isNumber(checker.getNonNullableType(checker.getTypeAtLocation(node.expression)))
                ? name
                : null;
        // A type such as `Intl.DateTimeFormat` is not a property access, so only calls and values are seen
        if (what) found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${what}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

describe('dates are formatted in utils/time.ts only', () => {
  it('no other source of the CLI formats a date', () => {
    const files = sources(SRC).filter((file) => !ALLOWED.includes(relative(SRC, file).split(sep).join('/')));
    expect(files.length).toBeGreaterThan(20);
    expect(dateFormatting(files)).toEqual([]);
  }, 60_000);

  it('the scan finds each way of formatting a date and lets numbers through', () => {
    const dir = mkdtempSync(join(tmpdir(), 'time-scan-'));
    try {
      const file = join(dir, 'planted.ts');
      writeFileSync(
        file,
        [
          'export const a = new Date().toLocaleDateString();',
          'export const b = new Date().toLocaleTimeString();',
          'export const c = new Intl.DateTimeFormat("en-US");',
          'export const d = new Date().toLocaleString();',
          'export const e = (when: Date | undefined) => when?.toLocaleString("en-US");',
          'export const f = (unknown: any) => unknown.toLocaleString();',
          'export const g = (n: number | undefined) => n?.toLocaleString("en-US");',
          'export const h = (12).toLocaleString("en-US");',
        ].join('\n')
      );
      expect(dateFormatting([file]).map((hit) => hit.slice(file.length + 1))).toEqual([
        '1 toLocaleDateString',
        '2 toLocaleTimeString',
        '3 Intl.DateTimeFormat',
        '4 toLocaleString',
        '5 toLocaleString',
        '6 toLocaleString',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
