import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Epic #844, DA6.13 (#857): in Deep research only, the investigation of a
 * sub-question may retrieve again and probe. The tools that do it
 * (`research/tools/investigation-tools`, DA6.14 and DA6.15) stay inside the
 * research run.
 *
 * Checked on the source (docs/specs/DATA_AGENT_RESEARCH.md, "Investigation loop"):
 * - only files under `data-agent/agent/research/` import the tools or a file
 *   behind them (statement and submit checks, probe result, budget, pack view),
 *   directly or through the `research/tools` index;
 * - no file under `data-agent/agent/nodes/`, `mcp/` or `benchmarks/control/`
 *   imports them (implied by the first rule, checked on its own so a failure
 *   names the boundary);
 * - only the `research/tools` index re-exports them;
 * - the investigation files import neither the business write service nor a
 *   Neo4j driver, and hold no Cypher;
 * - every tool is `retrieve`, `probe_sql` or `submit`, in the source and in
 *   what `createInvestigationTools` returns.
 *
 * The checks on the tools file wait for DA6.14 to add it. They do not pass
 * without it once another part of the loop exists.
 */
const SRC = join(__dirname, '..', '..', 'src');
const TOOLS_DIR = 'data-agent/agent/research/tools/';
const RESEARCH_DIR = 'data-agent/agent/research/';
const TOOLS_FILE = `${TOOLS_DIR}investigation-tools.ts`;
const TOOLS_INDEX = `${TOOLS_DIR}index.ts`;
/** The files of the loop's tools besides the tools file; only the loop's own code uses them. */
const PART_NAMES = ['investigation-budget', 'pack-view', 'statement-checks', 'submit-checks', 'probe-result'];
const INVESTIGATION_FILES = [TOOLS_FILE, ...PART_NAMES.map((n) => `${TOOLS_DIR}${n}.ts`)];
const LOOP_FILE = `${RESEARCH_DIR}tool-sub-run.ts`;
const FORBIDDEN_IMPORTERS = /^(data-agent\/agent\/nodes|mcp|benchmarks\/control)\//;
const TOOL_NAMES = ['retrieve', 'probe_sql', 'submit'];

interface SourceFile {
  path: string;
  text: string;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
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

const TOOL_MODULES = new RegExp(`data-agent/agent/research/tools(/(index|investigation-tools|${PART_NAMES.join('|')})(\\.[jt]s)?)?/?$`);

/** True when a specifier, resolved from `file`, is the tools file, a file behind it, or the folder index that may re-export them. */
function pointsAtTools(file: string, spec: string): boolean {
  const resolved = spec.startsWith('.') ? join('/', file, '..', spec).replace(/\\/g, '/').slice(1) : spec;
  return TOOL_MODULES.test(resolved);
}

const importsTools = (f: SourceFile) => specifiers(f.text).some((s) => pointsAtTools(f.path, s));

/** Files outside `research/` that import the investigation tools. */
function findToolImporters(list: SourceFile[]): string[] {
  return list
    .filter((f) => !f.path.startsWith(RESEARCH_DIR) && importsTools(f))
    .map((f) => f.path)
    .sort();
}

/** Files that pass the tools on to others, the folder index aside. Type re-exports are harmless. */
function findToolReExporters(list: SourceFile[]): string[] {
  return list
    .filter((f) => f.path !== TOOLS_INDEX)
    .filter((f) =>
      [...f.text.matchAll(/^\s*export\s+(?!type\b)[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/gm)].some((m) =>
        pointsAtTools(f.path, m[1]),
      ),
    )
    .map((f) => f.path)
    .sort();
}

/** What an investigation file holds that it must not. */
function forbiddenContent(file: SourceFile): string[] {
  const specs = specifiers(file.text);
  return [
    ...specs.filter((s) => /neo4j|neo-graph/.test(s)).map((s) => `neo4j import: ${s}`),
    ...specs.filter((s) => /business-ontology\.service$/.test(s)).map((s) => `write service import: ${s}`),
    ...(/\bBusinessOntologyService\b/.test(file.text) ? ['names BusinessOntologyService'] : []),
    ...(/\b(MATCH|MERGE)\s*\(/.test(file.text) ? ['holds Cypher'] : []),
  ];
}

/** Literal tool names (`name: '...'`) of a source text. */
const literalNames = (text: string) => [...text.matchAll(/\bname:\s*['"`]([^'"`]*)['"`]/g)].map((m) => m[1]);

/**
 * Stands for any option of the tools factory: building the tools calls no
 * service, so every property, call and conversion only has to exist.
 */
function anyOption(): unknown {
  const stub: unknown = new Proxy(function () {}, {
    get: (_target, key) => {
      if (key === 'then') return undefined;
      if (key === Symbol.toPrimitive) return () => 1;
      if (key === Symbol.iterator) return () => [][Symbol.iterator]();
      return stub;
    },
    apply: () => stub,
  });
  return stub;
}

describe('research investigation tools stay in the research run (architecture, DA6.13)', () => {
  const toolsFile = files.find((f) => f.path === TOOLS_FILE);

  it('the tools file exists once any other part of the loop does', () => {
    const parts = [...INVESTIGATION_FILES.slice(1), LOOP_FILE].filter((p) => existsSync(join(SRC, p)));
    const declared = files
      .filter((f) => f.path.startsWith(TOOLS_DIR) && literalNames(f.text).some((n) => TOOL_NAMES.includes(n)))
      .map((f) => f.path)
      .filter((p) => p !== TOOLS_FILE);
    // An investigation tool built in another file would escape the checks below.
    expect(declared).toEqual([]);
    if (!toolsFile) expect(parts).toEqual([]);
  });

  it('every file of the tools folder is either a concept tool file or scanned here', () => {
    const unlisted = files
      .map((f) => f.path)
      .filter((p) => p.startsWith(TOOLS_DIR) && p !== TOOLS_INDEX && !p.startsWith(`${TOOLS_DIR}concept-tool`))
      .filter((p) => !INVESTIGATION_FILES.includes(p));
    expect(unlisted).toEqual([]);
    expect(INVESTIGATION_FILES.filter((p) => !existsSync(join(SRC, p)))).toEqual([]);
  });

  it('only files under data-agent/agent/research/ import the investigation tools', () => {
    expect(findToolImporters(files)).toEqual([]);
  });

  it('no file under data-agent/agent/nodes/, mcp/ or benchmarks/control/ imports them', () => {
    expect(files.filter((f) => FORBIDDEN_IMPORTERS.test(f.path) && importsTools(f)).map((f) => f.path)).toEqual([]);
  });

  it('only the research/tools index re-exports them', () => {
    expect(findToolReExporters(files)).toEqual([]);
  });

  it('the investigation files import neither the write service nor a Neo4j driver, and hold no Cypher', () => {
    for (const f of files.filter((file) => INVESTIGATION_FILES.includes(file.path))) {
      expect({ file: f.path, found: forbiddenContent(f) }).toEqual({ file: f.path, found: [] });
    }
  });

  it('every tool name is retrieve, probe_sql or submit', () => {
    if (!toolsFile) return;
    expect(literalNames(toolsFile.text).filter((n) => !TOOL_NAMES.includes(n))).toEqual([]);

    // The built tools, so a name held in a constant or a variable is checked too.
    const { createInvestigationTools } = require(join(SRC, TOOLS_FILE));
    const built: string[] = createInvestigationTools(anyOption()).map((t: { name: string }) => t.name);
    expect(built.filter((n) => !TOOL_NAMES.includes(n))).toEqual([]);
    expect(built).toEqual(expect.arrayContaining(['retrieve', 'probe_sql']));
  });

  it('the rules fail on planted importers and a planted tools file (self-test)', () => {
    const planted: SourceFile[] = [
      { path: 'data-agent/agent/nodes/planner.node.ts', text: "import { createInvestigationTools } from '../research/tools/investigation-tools';" },
      { path: 'data-agent/agent/nodes/builder.node.ts', text: "import { createInvestigationTools } from '../research/tools';" },
      { path: 'mcp/mcp-tools.service.ts', text: "const t = await import('../data-agent/agent/research/tools/investigation-tools.js');" },
      { path: 'benchmarks/control/control-arm.ts', text: "const t = require('../../data-agent/agent/research/tools/index');" },
      { path: 'data-agent/agent/agent.service.ts', text: "import type { X } from './research/tools/investigation-tools';" },
      { path: 'data-agent/agent/research/tool-sub-run.ts', text: "import { createInvestigationTools } from './tools/investigation-tools';" },
      { path: 'data-agent/agent/nodes/ok.node.ts', text: "import { createWebSearchTool } from '../tools';" },
    ];
    expect(findToolImporters(planted)).toEqual([
      'benchmarks/control/control-arm.ts',
      'data-agent/agent/agent.service.ts',
      'data-agent/agent/nodes/builder.node.ts',
      'data-agent/agent/nodes/planner.node.ts',
      'mcp/mcp-tools.service.ts',
    ]);

    // A file behind the tools, imported directly.
    const direct: SourceFile[] = PART_NAMES.map((n) => ({
      path: `data-agent/agent/nodes/${n}.node.ts`,
      text: `import { x } from '../research/tools/${n}';`,
    }));
    expect(findToolImporters(direct)).toEqual(direct.map((f) => f.path).sort());
    expect(findToolImporters([{ path: 'mcp/x.ts', text: "const t = require('../data-agent/agent/research/tools/statement-checks.js');" }])).toEqual(['mcp/x.ts']);

    const reExport = "export { createInvestigationTools } from './tools/investigation-tools';";
    expect(
      findToolReExporters([
        { path: `${RESEARCH_DIR}sub-run.ts`, text: reExport },
        { path: TOOLS_INDEX, text: "export * from './investigation-tools';" },
        { path: LOOP_FILE, text: "export type { X } from './tools/investigation-tools';" },
      ]),
    ).toEqual([`${RESEARCH_DIR}sub-run.ts`]);

    const bad = [
      "import neo4j from 'neo4j-driver';",
      "import { BusinessOntologyService } from '../../../../ontologies/business/business-ontology.service';",
      "const q = 'MATCH (n) RETURN n';",
      "const tool = { name: 'list_datasets' };",
    ].join('\n');
    expect(forbiddenContent({ path: TOOLS_FILE, text: bad })).toHaveLength(4);
    expect(literalNames(bad)).toEqual(['list_datasets']);
  });
});
