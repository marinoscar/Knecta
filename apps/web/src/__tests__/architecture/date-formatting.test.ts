// Every date the web app shows goes through `ui/time.ts`
// (docs/specs/TIME-ZONES.md, "The test that forbids other formatting"). This
// reads the source with the TypeScript compiler and its type checker, so a
// date's `toLocaleString()` fails and a number's passes.
import { beforeAll, describe, expect, it } from 'vitest';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const SRC = resolve(__dirname, '../..');
const WEB = resolve(SRC, '..');

/** The module that formats dates. */
const MODULE = ['ui/time.ts', 'ui/timeZone.ts'];

type Rule =
  | 'Date#toLocale*'
  | 'Date#to*String'
  | 'Intl date formatter'
  | 'local Date accessor'
  | 'toISOString().slice';

/** Code that is not formatting. Only the named rules are allowed in the file. */
const ALLOWED: Record<string, { rules: Rule[]; reason: string }> = {
  'components/ai-usage/period.ts': {
    rules: ['toISOString().slice'],
    reason: 'AI usage days are UTC days: calendar arithmetic of the period sent to the API',
  },
  'components/pat/patExpiry.ts': {
    rules: [],
    reason: 'UTC calendar arithmetic of the token expiry preview (as the API computes it), not formatting',
  },
};

const LOCALE = new Set(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']);
const TO_STRING = new Set(['toDateString', 'toTimeString']);
const LOCAL_ACCESSORS = new Set([
  'getFullYear',
  'getMonth',
  'getDate',
  'getDay',
  'getHours',
  'getMinutes',
  'setDate',
  'setMonth',
  'setHours',
]);
const INTL = new Set(['DateTimeFormat', 'RelativeTimeFormat']);

interface Offence {
  rule: Rule;
  line: number;
  code: string;
}

function isDate(type: ts.Type): boolean {
  if (type.isUnionOrIntersection()) return type.types.some(isDate);
  if (type.flags & ts.TypeFlags.TypeParameter) {
    const constraint = type.getConstraint();
    return constraint ? isDate(constraint) : false;
  }
  return type.getSymbol()?.getName() === 'Date';
}

/** `a.name` or `a['name']`. */
function member(node: ts.Node): { object: ts.Expression; name: string } | null {
  if (ts.isPropertyAccessExpression(node)) return { object: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return { object: node.expression, name: node.argumentExpression.text };
  }
  return null;
}

function offences(file: ts.SourceFile, checker: ts.TypeChecker): Offence[] {
  const found: Offence[] = [];
  const add = (rule: Rule, node: ts.Node) =>
    found.push({ rule, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, code: node.getText(file) });

  const visit = (node: ts.Node) => {
    const access = member(node);
    if (access) {
      const { object, name } = access;
      const onDate = () => isDate(checker.getNonNullableType(checker.getTypeAtLocation(object)));
      if (LOCALE.has(name) && onDate()) add('Date#toLocale*', node);
      else if (TO_STRING.has(name) && onDate()) add('Date#to*String', node);
      else if (LOCAL_ACCESSORS.has(name) && onDate()) add('local Date accessor', node);
      else if (INTL.has(name) && ts.isIdentifier(object) && object.text === 'Intl') add('Intl date formatter', node);
      else if (name === 'slice' && ts.isCallExpression(object) && member(object.expression)?.name === 'toISOString') {
        add('toISOString().slice', node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function compilerOptions(): { options: ts.CompilerOptions; files: string[] } {
  const config = ts.readConfigFile(join(WEB, 'tsconfig.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, WEB);
  return { options: parsed.options, files: parsed.fileNames };
}

/** The offences of a file that exists only for the test of the rules. */
function offencesOfText(text: string): Offence[] {
  const path = join(SRC, '__virtual__.ts').replace(/\\/g, '/');
  const { options } = compilerOptions();
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (name) => name === path || fileExists(name);
  host.readFile = (name) => (name === path ? text : readFile(name));
  host.getSourceFile = (name, language, ...rest) =>
    name === path ? ts.createSourceFile(name, text, language, true) : getSourceFile(name, language, ...rest);
  const program = ts.createProgram([path], { ...options, types: [] }, host);
  return offences(program.getSourceFile(path)!, program.getTypeChecker());
}

describe('dates are formatted in one place', () => {
  /** Offences by file (relative to src), without the module and what ALLOWED names. */
  const offending = new Map<string, Offence[]>();
  let checked: string[] = [];

  beforeAll(() => {
    const { options, files } = compilerOptions();
    const program = ts.createProgram(files, options);
    const checker = program.getTypeChecker();
    for (const file of program.getSourceFiles()) {
      const name = relative(SRC, file.fileName).replace(/\\/g, '/');
      if (name.startsWith('..') || name.startsWith('__tests__/') || /\.(test|spec)\.tsx?$/.test(name)) continue;
      if (file.isDeclarationFile) continue;
      checked.push(name);
      if (MODULE.includes(name)) continue;
      const found = offences(file, checker).filter((o) => !ALLOWED[name]?.rules.includes(o.rule));
      if (found.length > 0) offending.set(name, found);
    }
  }, 180_000);

  it('tells a date from a number', () => {
    const found = offencesOfText(`
      declare const when: Date;
      declare const maybe: Date | null;
      declare const count: number;
      count.toLocaleString();
      when.getTime(); when.toISOString(); when.getUTCDate();
      when.toLocaleString();
      maybe?.toLocaleDateString();
      new Date().toLocaleTimeString();
      when.toDateString();
      when.getHours();
      when.setMonth(1);
      new Intl.DateTimeFormat('en-US');
      Intl.DateTimeFormat();
      new Intl.RelativeTimeFormat('en-US');
      when.toISOString().slice(0, 10);
      new Intl.NumberFormat('en-US');
      const options: Intl.DateTimeFormatOptions = {};
    `);
    expect(found.map((o) => o.line)).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  }, 120_000);

  it('reads the whole app', () => {
    expect(checked).toEqual(expect.arrayContaining(['App.tsx', ...MODULE]));
    expect(checked.length).toBeGreaterThan(300);
  });

  it('finds no date formatted outside ui/time.ts', () => {
    const messages = [...offending].flatMap(([file, found]) => found.map((o) => `${file}:${o.line} ${o.rule}: ${o.code}`));
    // Use the formatters or <DateTime>/<RelativeTime> of src/ui.
    expect(messages).toEqual([]);
  });

  it('keeps ALLOWED naming existing files, each with a reason', () => {
    expect(Object.keys(ALLOWED).filter((file) => !checked.includes(file))).toEqual([]);
    expect(Object.entries(ALLOWED).filter(([, entry]) => !entry.reason.trim())).toEqual([]);
  });
});
