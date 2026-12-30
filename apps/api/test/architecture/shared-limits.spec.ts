/**
 * The shared limits (#1406): no caller ignores the answer of a limiter, since a
 * promise that is not awaited is always "allowed" (and a refusal becomes an
 * unhandled rejection); every limiter has its own stable name; and only the
 * store writes its tables.
 *
 * `hit()` itself cannot be ignored in a condition (`tsc`: a promise has no
 * `allowed`). What `tsc` lets through is a check that answers nothing and
 * throws over the limit, called without `await`. This reads every source file
 * with the TypeScript parser and follows the wrappers from `hit()`.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import * as ts from 'typescript';

const SRC = join(__dirname, '../../src');

/**
 * Every function that counts a hit, directly or through another of these, by
 * name. A new one must be added here, and then its callers are checked.
 */
const LIMIT_CALLS = [
  'hit',
  'assertMayCheck',
  'assertMayTest',
  'assertRate',
  'checkBulkRateLimit',
  'checkDriftRateLimit',
  'checkRateLimit',
  'checkSuggestRateLimit',
  'countDiagnosticsDownload',
  'hitDomainSuggestRateLimit',
  'limitRestores',
];
/** `hit` is also a word of its own: only on a limiter or the store. */
const receiverOk = (name: string, callee: string) => name !== 'hit' || /limit/i.test(callee);
/** `assert` and `limit` are common names: only these receivers count. */
const QUALIFIED = [/^this\.(exports|checks|imports)\.assert$/, /^this\.limit$/];

/** Functions that call one of the above and are themselves what a request runs: a route handler, a guard or a service method that is awaited. */
const ENTRY_POINTS = [
  'assert', // ExcelRateLimit
  'canActivate',
  'check',
  'columns',
  'compare',
  'download',
  'draft',
  'element',
  'export',
  'exportAnswers',
  'exportReport',
  'fieldsLeavingResult',
  'getVersion',
  'impact',
  'import',
  'insights',
  'limit', // HistoryReadService
  'list',
  'ofConcept',
  'ofElement',
  'register',
  'restore',
  'restoreElement',
  'restoreLayer',
  'runModelTest',
  'upload',
  'usage', // CatalogUsageService
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') && !path.includes('__tests__') ? [path] : [];
  });
}

const parse = (name: string, text: string) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);

function isLimitCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
  const text = callee.getText().replace(/\s+/g, '');
  if (LIMIT_CALLS.includes(name)) return receiverOk(name, text);
  return QUALIFIED.some((pattern) => pattern.test(text));
}

type Fn = ts.FunctionLikeDeclaration;
const enclosing = (node: ts.Node): Fn | undefined => ts.findAncestor(node.parent, ts.isFunctionLike) as Fn | undefined;
const nameOf = (fn: Fn) => fn.name?.getText() ?? '';

/**
 * A call is used when it is awaited or returned. An arrow that only returns it
 * hands the promise to whoever takes the callback: its parameter must say so,
 * and the taker is checked where it calls it by a listed name or awaits it.
 */
function isUsed(node: ts.CallExpression): boolean {
  let child: ts.Node = node;
  while (ts.isParenthesizedExpression(child.parent)) child = child.parent;
  const parent = child.parent;
  return ts.isAwaitExpression(parent) || ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === child);
}

function violations(files: ts.SourceFile[]): string[] {
  const found: string[] = [];
  for (const file of files) {
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && isLimitCall(node)) {
        const where = `${file.fileName}:${file.getLineAndCharacterOfPosition(node.pos).line + 1}`;
        if (!isUsed(node)) found.push(`${where} ignores ${node.expression.getText()}`);
        const fn = enclosing(node);
        const name = fn ? nameOf(fn) : '';
        if (name && !LIMIT_CALLS.includes(name) && !ENTRY_POINTS.includes(name) && !HANDLERS.has(`${file.fileName}#${name}`)) {
          found.push(`${where} is in ${name}, which is not listed: add it to LIMIT_CALLS or ENTRY_POINTS`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

/** Route handlers (a method with an HTTP decorator) need no listing: Nest awaits them. */
const HANDLERS = new Set<string>();
const HTTP = /^(Get|Post|Put|Patch|Delete)$/;
function findHandlers(files: ts.SourceFile[]): void {
  for (const file of files) {
    const visit = (node: ts.Node) => {
      if (ts.isMethodDeclaration(node)) {
        const route = (ts.getDecorators(node) ?? []).some(
          (d) => ts.isCallExpression(d.expression) && HTTP.test(d.expression.expression.getText()),
        );
        if (route) HANDLERS.add(`${file.fileName}#${node.name.getText()}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
}

const files = sources(SRC).map((path) => parse(relative(SRC, path), readFileSync(path, 'utf8')));
findHandlers(files);

describe('shared limits (#1406)', () => {
  it('no caller ignores the answer of a limiter', () => {
    expect(violations(files)).toEqual([]);
  });

  it('the check finds an ignored call, also of a wrapper and in a callback', () => {
    const bad = parse(
      'bad.ts',
      `async function checkRateLimit() {
         limiter.hit('u');
         this.service.checkRateLimit('u');
         void this.checks.assert('u');
         const later = this.limiter.hit('u');
         run(() => { this.checkRateLimit('u'); });
       }`,
    );
    expect(violations([bad])).toHaveLength(5);
    const good = parse('good.ts', `async function checkRateLimit() { await limiter.hit('u'); return this.checkRateLimit('u'); }`);
    expect(violations([good])).toEqual([]);
  });

  it('a limiter is held under a name that says so, or its calls would not be found', () => {
    const hidden: string[] = [];
    for (const file of files) {
      const visit = (node: ts.Node) => {
        if (ts.isNewExpression(node) && ['RateLimiter', 'ExcelRateLimit'].includes(node.expression.getText())) {
          const holder = ts.findAncestor(node, (n) => ts.isPropertyDeclaration(n) || ts.isVariableDeclaration(n) || ts.isBinaryExpression(n));
          const name = holder && (ts.isBinaryExpression(holder) ? holder.left : (holder as ts.PropertyDeclaration).name).getText();
          // The three `ExcelRateLimit` that QUALIFIED names, and the two given to `limitRestores`, which calls them `limiter`
          if (!name || !(/limit/i.test(name) || ['exports', 'checks', 'imports', 'elementRestores', 'layerRestores'].includes(name))) hidden.push(`${file.fileName}: ${name}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    expect(hidden).toEqual([]);
  });

  it('every limiter has its own name, written as text', () => {
    const names: string[] = [];
    const unnamed: string[] = [];
    for (const file of files) {
      const visit = (node: ts.Node) => {
        const made =
          (ts.isNewExpression(node) && ['RateLimiter', 'ExcelRateLimit'].includes(node.expression.getText())) ||
          (ts.isCallExpression(node) &&
            node.expression.kind === ts.SyntaxKind.SuperKeyword &&
            /extends RateLimiter\b/.test(file.text));
        if (made) {
          const first = (node as ts.NewExpression).arguments?.[0];
          if (first && ts.isStringLiteral(first)) names.push(first.text);
          else unnamed.push(`${file.fileName}: ${node.getText().slice(0, 80)}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    // The two that build their names from a fixed part.
    expect(unnamed.map((u) => u.split(':')[0]).sort()).toEqual(['change-history/history-read.service.ts', 'excel-jobs/excel-rate-limit.ts']);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    expect(names.length).toBeGreaterThan(40);
    expect(names.filter((name) => !/^[a-z][a-z0-9.-]{0,40}$/.test(name))).toEqual([]);
  });

  it('only the store writes the tables of the shared limits', () => {
    const tables = /rate_limit_windows|unknown_login_attempts|client_assertion_proofs|\b(rateLimitWindow|unknownLoginAttempt|clientAssertionProof)\b/;
    const code = (f: ts.SourceFile) => f.text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(files.filter((f) => tables.test(code(f))).map((f) => f.fileName)).toEqual([
      'common/shared-limits/postgres-shared-limit-store.ts',
    ]);
  });
});
