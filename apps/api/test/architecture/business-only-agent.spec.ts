import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * BF.5 (#1232): an ontology with business concepts and no semantic model is
 * answered by `data-agent/agent/business-only/`, which reads terms and writes
 * words. It reaches no graph node, prompt or schema of the agent, no
 * grounding, no connection and no SQL, and changes no concept.
 *
 * The imports are an allow-list: a new one is judged here before it is used.
 * Only `agent.service.ts` imports the folder.
 */
const SRC = join(__dirname, '..', '..', 'src');
const FOLDER = 'data-agent/agent/business-only/';

/** Modules the folder may import a value from. */
const VALUES = new Set([
  '@langchain/core/messages',
  'zod',
  'ai-usage/token-budget.exception',
  'data-agent/answer-end',
  'data-agent/chat-deleted',
  'data-agent/agent/utils/activity',
  'data-agent/agent/utils/activity-progress',
  'data-agent/agent/utils/concept-coverage',
  'data-agent/agent/utils/data-agent-tracer',
  'data-agent/agent/utils/information',
  'data-agent/agent/utils/result-caveats',
  'data-agent/agent/utils/token-tracker',
  'data-agent/agent/utils/write-request',
  'ontologies/business/business-validator',
  'ontologies/grounding/lexical',
  'ontologies/suggestions/definition-questions',
]);
/** Modules it may import types from: erased, so nothing of them runs here. */
const TYPES = new Set([
  '@nestjs/common',
  'data-agent/data-agent.service',
  'data-agent/diagnostics',
  'data-agent/agent/phase-models',
  'data-agent/agent/suggestions/follow-ups',
  'data-agent/agent/types',
  'llm/llm.service',
  'ontologies/business/business-ontology-read.service',
  'ontologies/business/business-search.service',
  'ontologies/business/business.types',
]);

interface SourceFile {
  path: string;
  text: string;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}
const files: SourceFile[] = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));

const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

/** Every import, export-from, require and dynamic import, resolved to a path under `src/` or a package name. */
function imports({ path, text }: SourceFile): Array<{ target: string; typeOnly: boolean }> {
  const found = [...withoutComments(text).matchAll(/(?:\b(import|export)\s+(type\s+)?[^'";]*?\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)];
  return found.map((m) => ({
    target: m[3].startsWith('.') ? join('/', path, '..', m[3]).replace(/\\/g, '/').slice(1) : m[3],
    typeOnly: m[2] !== undefined,
  }));
}

/** What a file of the folder imports and may not. */
export function forbiddenImports(file: SourceFile): string[] {
  return imports(file)
    .filter(({ target, typeOnly }) => !`${target}/`.startsWith(FOLDER) && !target.startsWith(FOLDER) && !VALUES.has(target) && !(typeOnly && TYPES.has(target)))
    .map(({ target }) => target);
}

const importers = (list: SourceFile[]) => list.filter((f) => !f.path.startsWith(FOLDER) && imports(f).some((i) => i.target.startsWith(FOLDER.slice(0, -1)))).map((f) => f.path);

describe('the business-only module of the Data Agent (architecture, BF.5)', () => {
  const folder = files.filter((f) => f.path.startsWith(FOLDER));

  it('exists', () => expect(folder.map((f) => f.path)).toContain(`${FOLDER}run.ts`));

  it.each(folder.map((f) => [f.path, f] as const))('%s imports only what is allowed', (_path, file) => {
    expect(forbiddenImports(file)).toEqual([]);
  });

  it('holds no SQL and no Cypher, and calls no write of the business model', () => {
    for (const file of folder) {
      const code = withoutComments(file.text);
      expect(code).not.toMatch(/\bSELECT\s+[\w*"]|\bMATCH\s*\(|executeQuery|runValidatedQuery|\$queryRaw/);
      expect(code).not.toMatch(/\breads\.(create|update|replace|delete|import|write|seed|restore)/);
    }
  });

  it('is imported by the agent service only', () => {
    expect(importers(files)).toEqual(['data-agent/agent/agent.service.ts']);
  });

  it('every allowed import is used, so the list does not outlive its reason', () => {
    const used = new Set(folder.flatMap((f) => imports(f).map((i) => i.target)));
    expect([...VALUES, ...TYPES].filter((t) => !used.has(t))).toEqual([]);
  });

  describe('self-test', () => {
    const planted = (line: string) => forbiddenImports({ path: `${FOLDER}planted.ts`, text: line });

    it.each([
      ["import { DiscoveryService } from '../../../discovery/discovery.service';", 'discovery/discovery.service'],
      ["import type { DiscoveryService } from '../../../discovery/discovery.service';", 'discovery/discovery.service'],
      ["import { buildDataAgentGraph } from '../graph';", 'data-agent/agent/graph'],
      ["import {\n  createRouterNode,\n} from '../nodes/router.node';", 'data-agent/agent/nodes/router.node'],
      ["import { buildRouterPrompt } from '../prompts/router.prompt';", 'data-agent/agent/prompts/router.prompt'],
      ["export { runValidatedQuery } from '../sql/run-validated-query';", 'data-agent/agent/sql/run-validated-query'],
      ["const d = await import('@duckdb/node-api');", '@duckdb/node-api'],
      ["const pg = require('pg');", 'pg'],
      ["import { GroundingService } from '../../../ontologies/grounding/grounding.service';", 'ontologies/grounding/grounding.service'],
      ["import type { BusinessOntologyService } from '../../../ontologies/business/business-ontology.service';", 'ontologies/business/business-ontology.service'],
      // Allowed as a type only
      ["import { LlmService } from '../../../llm/llm.service';", 'llm/llm.service'],
    ])('refuses %s', (line, target) => expect(planted(line)).toEqual([target]));

    it('takes an allowed import and one inside the folder', () => {
      expect(planted("import { z } from 'zod';\nimport { ask } from './run';\nimport type { LlmService } from '../../../llm/llm.service';")).toEqual([]);
    });

    it('finds another importer of the folder', () => {
      expect(importers([{ path: 'mcp/x.ts', text: "import { answerBusinessOnly } from '../data-agent/agent/business-only/run';" }])).toEqual(['mcp/x.ts']);
    });
  });
});
