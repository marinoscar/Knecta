import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * BF.6 (#1233, epic #1226): attributes without data in the Data Agent.
 *
 * - The names and the status of business attributes are read by one service
 *   and reach no prompt and no context pack.
 * - The nodes and prompts do not know the mode: only `agent.service.ts` reads
 *   it, and the graph is wired through `withPartialAnswer` at one place.
 * - The decision is one pure function: it reads nothing and calls no model.
 * - No MCP code reaches any of it.
 */
const SRC = join(__dirname, '..', '..', 'src');
const FOLDER = 'data-agent/agent/partial-answer/';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !/\.(spec|fixture)\.ts$/.test(path) ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));
const naming = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path).sort();
const imports = (path: string) => [...files.find((f) => f.path === path)!.text.matchAll(/^import (?!type )[\s\S]*?from '([^']+)'/gm)].map((m) => m[1]);

describe('attributes without data (architecture)', () => {
  it('one service reads the attributes', () => {
    expect(naming(/\battributesNamed\b/)).toEqual([`${FOLDER}data-gaps.service.ts`, 'ontologies/business/business-ontology-read.service.ts']);
    expect(naming(/\bDataGapsService\b/)).toEqual([
      'data-agent/agent/agent.service.ts',
      `${FOLDER}data-gaps.service.ts`,
      'data-agent/data-agent.module.ts',
      'data-agent/data-agent.service.ts',
    ]);
  });

  it('the mode is read at one place, and the graph changes at one place', () => {
    expect(naming(/guards\.partialAnswer\?|\bpartialAnswerMode\b/)).toEqual(['data-agent/agent/agent.service.ts', 'settings/system-settings/system-settings.service.ts']);
    expect(naming(/\bwithPartialAnswer\b/)).toEqual(['data-agent/agent/graph.ts', `${FOLDER}partial-answer.nodes.ts`]);
    expect(naming(/\bdecidePartialAnswer\(/)).toEqual([`${FOLDER}partial-answer.nodes.ts`, `${FOLDER}partial-answer.ts`]);
  });

  it('the decision reads nothing and calls no model', () => {
    const decision = `${FOLDER}partial-answer.ts`;
    expect(imports(decision).filter((from) => !/\/(lexical|concept-coverage|result-caveats)$/.test(from))).toEqual([]);
    expect(files.find((f) => f.path === decision)!.text).not.toMatch(/\basync\b|\bawait\b|\binvoke\b|Date\.now|new Date/);
  });

  it('no name or status of an attribute is in a prompt: they get the words of the question only', () => {
    const prompt = files.find((f) => f.path === `${FOLDER}partial-answer.prompt.ts`)!.text;
    expect(prompt).not.toMatch(/\.(gaps|displayName|definition|status)\b/);
  });

  it('no MCP, OAuth or research code reaches it', () => {
    const outside = files.filter((f) => /^(mcp|oauth)\/|\/research\//.test(f.path));
    expect(outside.length).toBeGreaterThan(0);
    expect(outside.filter((f) => /partial-answer\/|DataGapsService/.test(f.text)).map((f) => f.path)).toEqual([]);
  });
});
