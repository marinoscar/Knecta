import * as ts from 'typescript';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { dirname, join, relative, resolve } from 'path';

/**
 * Which HTTP routes reach a set of functions inside the request, read from the
 * source: every controller method is followed through `this.service.method()`,
 * imported functions and `new Class()`, by the declared types. No type checker,
 * so it takes seconds. It errs on the side of reaching: a function that is only
 * passed on counts as called, and a call on an interface reaches every class
 * that implements it.
 */

const SRC = resolve(__dirname, '../../src');
const HTTP = new Set(['Get', 'Post', 'Put', 'Patch', 'Delete', 'All']);

interface ClassInfo {
  name: string;
  file: string;
  node: ts.ClassDeclaration;
  base?: string;
  implementing: string[];
  members: Map<string, ts.Node>;
  fields: Map<string, string[]>;
}

interface FileInfo {
  path: string;
  imports: Map<string, { from: string; name: string }>;
  exportsFrom: { from: string; names: Map<string, string> | null }[];
  functions: Map<string, ts.Node>;
  classes: Map<string, ClassInfo>;
  /** Interfaces and type aliases. */
  types: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>;
}

export interface Route {
  /** `METHOD /path`, without the `/api` prefix. */
  route: string;
  controller: string;
  method: string;
  file: string;
  /** Names of the decorators on the method and on its class. */
  decorators: string[];
  /** One way from the route to a sink; absent when none is reached. */
  via?: string[];
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return /\.ts$/.test(name) && !/\.(spec|d)\.ts$/.test(name) ? [path] : [];
  });
}

function typeNames(node: ts.Node | undefined): string[] {
  const names: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName)) names.push(n.typeName.text);
    if (ts.isExpressionWithTypeArguments(n) && ts.isIdentifier(n.expression)) names.push(n.expression.text);
    n.forEachChild(visit);
  };
  if (node) visit(node);
  return names;
}

function nameOf(node: { name?: ts.PropertyName | ts.BindingName }): string | undefined {
  return node.name && (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name) || ts.isStringLiteral(node.name)) ? node.name.text : undefined;
}

function decoratorsOf(node: ts.Node): { name: string; args: readonly ts.Expression[] }[] {
  return (ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : []).flatMap(({ expression }) =>
    ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)
      ? [{ name: expression.expression.text, args: expression.arguments }]
      : [],
  );
}

function pathOf(args: readonly ts.Expression[]): string {
  const arg = args[0];
  if (!arg) return '';
  if (ts.isStringLiteralLike(arg)) return arg.text;
  if (ts.isObjectLiteralExpression(arg)) {
    const path = arg.properties.find((p) => ts.isPropertyAssignment(p) && nameOf(p) === 'path') as ts.PropertyAssignment | undefined;
    return path && ts.isStringLiteralLike(path.initializer) ? path.initializer.text : '';
  }
  return arg.getText();
}

class Sources {
  readonly files = new Map<string, FileInfo>();
  private readonly implementers = new Map<string, ClassInfo[]>();

  constructor() {
    for (const path of sources(SRC)) this.files.set(path, this.read(path));
    for (const { classes } of this.files.values()) {
      for (const info of classes.values()) {
        for (const parent of [info.base, ...info.implementing]) {
          if (parent) this.implementers.set(parent, [...(this.implementers.get(parent) ?? []), info]);
        }
      }
    }
  }

  private locate(from: string, specifier: string): string | undefined {
    if (!specifier.startsWith('.')) return undefined;
    const base = resolve(dirname(from), specifier);
    return [`${base}.ts`, join(base, 'index.ts')].find((p) => existsSync(p));
  }

  private read(path: string): FileInfo {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const file: FileInfo = { path, imports: new Map(), exportsFrom: [], functions: new Map(), classes: new Map(), types: new Map() };
    for (const node of source.statements) {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const from = this.locate(path, node.moduleSpecifier.text);
        const bindings = node.importClause?.namedBindings;
        if (from && bindings && ts.isNamedImports(bindings)) {
          for (const e of bindings.elements) file.imports.set(e.name.text, { from, name: (e.propertyName ?? e.name).text });
        }
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const from = this.locate(path, node.moduleSpecifier.text);
        const names =
          node.exportClause && ts.isNamedExports(node.exportClause)
            ? new Map(node.exportClause.elements.map((e) => [e.name.text, (e.propertyName ?? e.name).text] as const))
            : null;
        if (from) file.exportsFrom.push({ from, names });
      } else if (ts.isFunctionDeclaration(node) && node.name) {
        file.functions.set(node.name.text, node);
      } else if (ts.isVariableStatement(node)) {
        for (const d of node.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) file.functions.set(d.name.text, d.initializer);
      } else if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
        file.types.set(node.name.text, node);
      } else if (ts.isClassDeclaration(node) && node.name) {
        file.classes.set(node.name.text, this.readClass(path, node));
      }
    }
    return file;
  }

  private readClass(file: string, node: ts.ClassDeclaration): ClassInfo {
    const heritage = (token: ts.SyntaxKind) => (node.heritageClauses ?? []).filter((h) => h.token === token).flatMap((h) => h.types.flatMap(typeNames));
    const info: ClassInfo = {
      name: node.name!.text,
      file,
      node,
      base: heritage(ts.SyntaxKind.ExtendsKeyword)[0],
      implementing: heritage(ts.SyntaxKind.ImplementsKeyword),
      members: new Map(),
      fields: new Map(),
    };
    for (const m of node.members) {
      const name = nameOf(m as { name?: ts.PropertyName });
      if (ts.isConstructorDeclaration(m)) {
        info.members.set('constructor', m);
        for (const p of m.parameters) if (nameOf(p)) info.fields.set(nameOf(p)!, typeNames(p.type));
      } else if (ts.isPropertyDeclaration(m) && name) {
        info.fields.set(name, [...typeNames(m.type), ...(m.initializer && ts.isNewExpression(m.initializer) ? [m.initializer.expression.getText()] : [])]);
        if (m.initializer) info.members.set(name, m.initializer);
      } else if (name) info.members.set(name, m);
    }
    return info;
  }

  /** The file and local name behind a name used in a file, through re-exports. */
  resolve(path: string, name: string, seen = new Set<string>()): { file: FileInfo; name: string } | undefined {
    const file = this.files.get(path);
    if (!file || seen.has(`${path}#${name}`)) return undefined;
    seen.add(`${path}#${name}`);
    if (file.functions.has(name) || file.classes.has(name) || file.types.has(name)) return { file, name };
    const imported = file.imports.get(name);
    if (imported) return this.resolve(imported.from, imported.name, seen);
    for (const { from, names } of file.exportsFrom) {
      if (names && !names.has(name)) continue;
      const found = this.resolve(from, names?.get(name) ?? name, seen);
      if (found) return found;
    }
    return undefined;
  }

  /** The classes a type name stands for: the class with its subclasses, or those behind an interface or alias. */
  classesOf(path: string, name: string, seen = new Set<string>()): ClassInfo[] {
    const found = this.resolve(path, name);
    if (!found || seen.has(`${found.file.path}#${found.name}`)) return [];
    seen.add(`${found.file.path}#${found.name}`);
    const own = found.file.classes.get(found.name);
    const under = (this.implementers.get(found.name) ?? []).flatMap((c) => [c, ...(this.implementers.get(c.name) ?? [])]);
    const behind = typeNames(found.file.types.get(found.name)).flatMap((t) => this.classesOf(found.file.path, t, seen));
    return [...(own ? [own] : []), ...under, ...behind, ...this.shapedLike(found)];
  }

  /** The classes with every method of an interface, whether they say `implements` or not. */
  private shapedLike(found: { file: FileInfo; name: string }): ClassInfo[] {
    const methods = this.methodsOf(found.file.path, found.name);
    if (methods.length === 0) return [];
    return [...this.files.values()].flatMap((f) => [...f.classes.values()]).filter((c) => methods.every((m) => c.members.has(m)));
  }

  private methodsOf(path: string, name: string): string[] {
    const found = this.resolve(path, name);
    const node = found?.file.types.get(found.name);
    if (!found || !node || !ts.isInterfaceDeclaration(node)) return [];
    const own = node.members.flatMap((m) => (ts.isMethodSignature(m) && !m.questionToken && nameOf(m) ? [nameOf(m)!] : []));
    const parents = (node.heritageClauses ?? []).flatMap((h) => h.types.flatMap((t) => typeNames(t).slice(0, 1)));
    return [...own, ...parents.flatMap((p) => this.methodsOf(found.file.path, p))];
  }

  /** The type of a property of an interface or an alias of an object type. */
  propertyOf(path: string, type: string, name: string, seen = new Set<string>()): Types | undefined {
    const found = this.resolve(path, type);
    const node = found?.file.types.get(found.name);
    if (!found || !node || seen.has(`${found.file.path}#${found.name}`)) return undefined;
    seen.add(`${found.file.path}#${found.name}`);
    let own: Types | undefined;
    const visit = (n: ts.Node): void => {
      if (ts.isPropertySignature(n) && nameOf(n) === name) own ??= { path: found.file.path, names: typeNames(n.type) };
      else n.forEachChild(visit);
    };
    visit(node);
    if (own) return own;
    for (const parent of typeNames(node)) {
      const inherited = this.propertyOf(found.file.path, parent, name, seen);
      if (inherited) return inherited;
    }
    return undefined;
  }

  member(info: ClassInfo, name: string): { owner: ClassInfo; node: ts.Node } | undefined {
    const node = info.members.get(name);
    if (node) return { owner: info, node };
    const base = info.base ? this.resolve(info.file, info.base) : undefined;
    const parent = base?.file.classes.get(base.name);
    return parent ? this.member(parent, name) : undefined;
  }

  fieldTypes(info: ClassInfo, name: string): { path: string; types: string[] } | undefined {
    const types = info.fields.get(name);
    if (types) return { path: info.file, types };
    const base = info.base ? this.resolve(info.file, info.base) : undefined;
    const parent = base?.file.classes.get(base.name);
    return parent ? this.fieldTypes(parent, name) : undefined;
  }
}

interface Step {
  id: string;
  node: ts.Node;
  path: string;
  self?: ClassInfo;
}

/** Type names, with the file they are written in. */
interface Types {
  path: string;
  names: string[];
}

/** `await x`, `(x)`, `x!`, `x as T` → `x`. */
function bare(node: ts.Expression): ts.Expression {
  return ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
    ? bare(node.expression)
    : node;
}

/** The functions, methods and constructors a piece of code mentions. */
function stepsFrom(sources: Sources, { node, path, self }: Step): Step[] {
  const steps: Step[] = [];
  const locals = new Map<string, Types | undefined>();

  const method = (info: ClassInfo, name: string, as = info) => {
    const found = sources.member(info, name);
    if (found) steps.push({ id: `${info.name}.${name}`, node: found.node, path: found.owner.file, self: as });
  };
  const named = (name: string) => {
    const found = sources.resolve(path, name);
    const fn = found?.file.functions.get(found.name);
    if (found && fn) steps.push({ id: found.name, node: fn, path: found.file.path });
  };
  const classes = (types: Types | undefined) => (types?.names ?? []).flatMap((name) => sources.classesOf(types!.path, name));
  /** The type of `x.name` for an `x` of these types. */
  const property = (types: Types | undefined, name: string): Types | undefined => {
    for (const info of classes(types)) {
      const field = sources.fieldTypes(info, name);
      if (field) return { path: field.path, names: field.types };
    }
    for (const type of types?.names ?? []) {
      const found = sources.propertyOf(types!.path, type, name);
      if (found) return found;
    }
    return undefined;
  };
  const returned = (fn: ts.Node, at: string): Types | undefined => {
    if (!ts.isFunctionLike(fn)) return undefined;
    if (fn.type) return { path: at, names: typeNames(fn.type) };
    const names: string[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isNewExpression(n)) names.push(n.expression.getText());
      n.forEachChild(visit);
    };
    visit(fn);
    return { path: at, names };
  };
  const typeOf = (expression: ts.Expression): Types | undefined => {
    const e = bare(expression);
    if (e.kind === ts.SyntaxKind.ThisKeyword) return self && { path: self.file, names: [self.name] };
    if (ts.isNewExpression(e)) return { path, names: [e.expression.getText()] };
    if (ts.isIdentifier(e)) return locals.get(e.text);
    if (ts.isPropertyAccessExpression(e)) return property(typeOf(e.expression), e.name.text);
    if (ts.isCallExpression(e)) {
      const callee = bare(e.expression);
      if (ts.isIdentifier(callee)) {
        const found = sources.resolve(path, callee.text);
        const fn = found?.file.functions.get(found.name);
        return fn && returned(fn, found!.file.path);
      }
      if (ts.isPropertyAccessExpression(callee)) {
        for (const info of classes(typeOf(callee.expression))) {
          const found = sources.member(info, callee.name.text);
          if (found) return returned(found.node, found.owner.file);
        }
      }
    }
    return undefined;
  };
  const declare = (name: ts.BindingName, types: Types | undefined): void => {
    if (ts.isIdentifier(name)) locals.set(name.text, types);
    else if (ts.isObjectBindingPattern(name)) {
      for (const e of name.elements) declare(e.name, property(types, (e.propertyName ?? e.name).getText()));
    }
  };

  const visit = (n: ts.Node): void => {
    if (ts.isTypeNode(n)) return;
    if (ts.isParameter(n) || ts.isVariableDeclaration(n)) {
      declare(n.name, n.type ? { path, names: typeNames(n.type) } : n.initializer && typeOf(n.initializer));
      if (n.initializer) visit(n.initializer);
      return;
    }
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression)) {
      // Its methods can be called where it is handed to
      const found = sources.resolve(path, n.expression.text);
      const info = found?.file.classes.get(found.name);
      if (info) for (const name of info.members.keys()) method(info, name);
    }
    if (ts.isPropertyAccessExpression(n)) {
      const left = bare(n.expression);
      if (left.kind === ts.SyntaxKind.SuperKeyword && self?.base) {
        for (const info of sources.classesOf(self.file, self.base).slice(0, 1)) method(info, n.name.text, self);
        return;
      }
      if (left.kind === ts.SyntaxKind.ThisKeyword) {
        if (self) method(self, n.name.text);
        return;
      }
      for (const info of classes(typeOf(left))) method(info, n.name.text);
      if (ts.isIdentifier(left) && !locals.has(left.text)) {
        // A static method
        const found = sources.resolve(path, left.text);
        const info = found?.file.classes.get(found.name);
        if (info) method(info, n.name.text);
      }
      visit(n.expression);
      return;
    }
    if (ts.isPropertyAssignment(n)) return visit(n.initializer);
    if (ts.isIdentifier(n)) {
      if (!locals.has(n.text)) named(n.text);
      return;
    }
    n.forEachChild(visit);
  };
  visit(node);
  return steps;
}

let read: Sources | undefined;

/** Every route of the API, with the way it reaches one of `sinks` (`function` or `Class.method`) when it does. */
export function routesReaching(sinks: ReadonlySet<string>, stopAt: ReadonlySet<string> = new Set()): Route[] {
  const all = (read ??= new Sources());
  const known = new Map<string, Step[]>();
  const next = (step: Step) => {
    const key = `${step.path}#${step.self?.name ?? ''}#${step.id}`;
    if (!known.has(key)) known.set(key, stepsFrom(all, step));
    return known.get(key)!;
  };
  const wayToSink = (start: Step): string[] | undefined => {
    const seen = new Set<string>();
    const queue: { step: Step; way: string[] }[] = [{ step: start, way: [] }];
    for (let item = queue.shift(); item; item = queue.shift()) {
      for (const step of next(item.step)) {
        const way = [...item.way, step.id];
        if (sinks.has(step.id)) return way;
        const key = `${step.path}#${step.id}`;
        if (seen.has(key) || stopAt.has(step.id)) continue;
        seen.add(key);
        queue.push({ step, way });
      }
    }
    return undefined;
  };

  const routes: Route[] = [];
  for (const file of all.files.values()) {
    for (const info of file.classes.values()) {
      const onClass = decoratorsOf(info.node);
      const controller = onClass.find((d) => d.name === 'Controller');
      if (!controller) continue;
      for (const [name, node] of info.members) {
        const decorators = decoratorsOf(node);
        for (const { name: verb, args } of decorators.filter((d) => HTTP.has(d.name))) {
          const path = [pathOf(controller.args), pathOf(args)].filter(Boolean).join('/');
          const via = wayToSink({ id: `${info.name}.${name}`, node, path: file.path, self: info });
          routes.push({
            route: `${verb.toUpperCase()} /${path}`,
            controller: info.name,
            method: name,
            file: relative(SRC, file.path),
            decorators: [...decorators, ...onClass].map((d) => d.name),
            ...(via ? { via } : {}),
          });
        }
      }
    }
  }
  return routes;
}
