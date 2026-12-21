import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Epic #333, DA4.8 (#341): the research concept tools are the one place a
 * model navigates the business layer, so they stay inside the research run.
 *
 * Checked on the source (docs/specs/DATA_AGENT_RESEARCH.md sections 4 and 9):
 * - only files under `data-agent/agent/research/` import `research/tools`;
 * - no file under `data-agent/agent/nodes/`, `mcp/` or `benchmarks/control/`
 *   imports it (implied by the first rule, checked on its own so a failure
 *   names the boundary);
 * - no tool name in the folder starts with `create_`, `update_` or `delete_`;
 * - the folder imports neither the write service (`business-ontology.service`)
 *   nor a Neo4j driver, and holds no Cypher.
 *
 * `findToolImporters` is exported to the self-test below, which proves the
 * rule fails when a node outside `research/` imports the tools.
 */
const SRC = join(__dirname, '..', '..', 'src');
const TOOLS_DIR = 'data-agent/agent/research/tools/';
const RESEARCH_DIR = 'data-agent/agent/research/';
const FORBIDDEN_IMPORTERS = /^(data-agent\/agent\/nodes|mcp|benchmarks\/control)\//;

interface SourceFile {
  path: string;
  text: string;
}

function sourceFiles(dir: string, withSpecs = false): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path, withSpecs);
    return path.endsWith('.ts') && (withSpecs || !path.endsWith('.spec.ts')) ? [path] : [];
  });
}

const rel = (path: string) => relative(SRC, path).replace(/\\/g, '/');
const files: SourceFile[] = sourceFiles(SRC).map((path) => ({ path: rel(path), text: readFileSync(path, 'utf8') }));

/** Module specifiers of every import, export-from, require and dynamic import of a file. */
function specifiers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)) out.push(m[1]);
  return out;
}

/** True when a specifier, resolved from `file`, points into the tools folder. */
function pointsAtTools(file: string, spec: string): boolean {
  if (!spec.startsWith('.')) return /data-agent\/agent\/research\/tools(\/|$)/.test(spec);
  const resolved = join('/', file, '..', spec).replace(/\\/g, '/').slice(1);
  return `${resolved}/`.startsWith(TOOLS_DIR);
}

/** Files outside `research/` that import the tools folder. */
export function findToolImporters(list: SourceFile[]): string[] {
  return list
    .filter((f) => !f.path.startsWith(RESEARCH_DIR) && specifiers(f.text).some((s) => pointsAtTools(f.path, s)))
    .map((f) => f.path)
    .sort();
}

describe('research concept tools stay in the research run (architecture, DA4.8)', () => {
  const toolFiles = files.filter((f) => f.path.startsWith(TOOLS_DIR));

  it('the tools folder exists and builds the four tools', () => {
    const factory = toolFiles.find((f) => f.path === `${TOOLS_DIR}concept-tools.ts`);
    expect(factory).toBeDefined();
    for (const name of ['search_concepts', 'get_concept', 'concept_neighbourhood', 'concept_hierarchy']) {
      expect(factory!.text).toContain(`name: '${name}'`);
    }
  });

  it('only files under data-agent/agent/research/ import research/tools', () => {
    expect(findToolImporters(files)).toEqual([]);
  });

  it('no file under data-agent/agent/nodes/, mcp/ or benchmarks/control/ imports it', () => {
    const offenders = files
      .filter((f) => FORBIDDEN_IMPORTERS.test(f.path) && specifiers(f.text).some((s) => pointsAtTools(f.path, s)))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('no tool name in the folder starts with create_, update_ or delete_', () => {
    const names = toolFiles.flatMap((f) => [...f.text.matchAll(/\bname:\s*['"]([a-z_]+)['"]/g)].map((m) => m[1]));
    expect(names.length).toBeGreaterThanOrEqual(4);
    expect(names.filter((n) => /^(create|update|delete)_/.test(n))).toEqual([]);
  });

  it('the folder imports neither the write service nor a Neo4j driver, and holds no Cypher', () => {
    const folder = sourceFiles(join(SRC, TOOLS_DIR), true).map((path) => ({ path: rel(path), text: readFileSync(path, 'utf8') }));
    for (const f of folder) {
      const specs = specifiers(f.text);
      expect({ file: f.path, writeService: specs.filter((s) => /business-ontology\.service$/.test(s)) }).toEqual({ file: f.path, writeService: [] });
      expect({ file: f.path, neo4j: specs.filter((s) => /neo4j|neo-graph/.test(s)) }).toEqual({ file: f.path, neo4j: [] });
      expect(/\bBusinessOntologyService\b/.test(f.text)).toBe(false);
      if (f.path.endsWith('.spec.ts')) continue;
      expect({ file: f.path, cypher: /\b(MATCH|MERGE)\s*\(/.test(f.text) }).toEqual({ file: f.path, cypher: false });
    }
  });

  it('the rule fails when a node outside research/ imports the tools (self-test)', () => {
    const planted: SourceFile[] = [
      { path: 'data-agent/agent/nodes/planner.node.ts', text: "import { createConceptTools } from '../research/tools';" },
      { path: 'mcp/mcp-tools.service.ts', text: "import { createConceptTools } from '../data-agent/agent/research/tools/concept-tools';" },
      { path: 'benchmarks/control/control-arm.ts', text: "const t = require('../../data-agent/agent/research/tools/index');" },
      { path: 'data-agent/agent/research/scope.node.ts', text: "import { createConceptTools } from './tools';" },
      { path: 'data-agent/agent/nodes/ok.node.ts', text: "import { createWebSearchTool } from '../tools';" },
    ];
    expect(findToolImporters(planted)).toEqual([
      'benchmarks/control/control-arm.ts',
      'data-agent/agent/nodes/planner.node.ts',
      'mcp/mcp-tools.service.ts',
    ]);
  });
});
