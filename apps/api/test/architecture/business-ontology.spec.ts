import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { MCP_TOOL_DEFINITIONS } from '../../src/mcp/mcp-tools.service';
import { MCP_TOOL_SCOPES } from '../../src/oauth/oauth.constants';

/**
 * Epic #202 invariant 5 (BO.4): only a signed-in user with ontologies:write
 * creates or changes a concept, a relationship or a mapping, through the
 * business API. No agent node, MCP tool, model output or job does; the one
 * exception is the deterministic seed (BO.5), which may call `seed` only.
 *
 * Checked on the source:
 * - the write service is imported only by its controller, the module and
 *   the seed;
 * - its write methods are called only from the controller (and `seed` only
 *   from the seed);
 * - only the write service writes the four business tables;
 * - nothing under data-agent/, mcp/, oauth/ or a job module imports the write
 *   surface (the read service is the allowed read surface).
 *
 * `findOffenders` is exported to the self-test below, which proves the rule
 * fails when a Data Agent file imports the service.
 */
const SRC = join(__dirname, '..', '..', 'src');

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

const files: SourceFile[] = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));

const DIR = 'ontologies/business/';
const SERVICE = `${DIR}business-ontology.service.ts`;
const CONTROLLER = `${DIR}business-ontology.controller.ts`;
const PROJECTION = `${DIR}business-projection.service.ts`;
const MODULE = 'ontologies/ontologies.module.ts';
/** BO.5 adds this file; it may call `seed` and (SMQ.20) `seedDomains` only. */
const SEED = `${DIR}business-seed.service.ts`;
const SEED_METHODS = ['seed', 'seedDomains'];
const WRITE_METHODS = [
  'createConcept',
  'replaceConcept',
  'deleteConcept',
  'putConceptMapping',
  'importLayer',
  // SMQ.20 (#483): domains
  'assignDomain',
  'renameDomain',
  'removeDomain',
  ...SEED_METHODS,
];
const CONTROLLER_METHODS = WRITE_METHODS.filter((m) => !SEED_METHODS.includes(m));
const TABLES = ['ontologyBusinessModel', 'ontologyConcept', 'ontologyConceptRelationship', 'ontologyConceptMapping'];
const SQL_TABLES = ['ontology_business_models', 'ontology_concepts', 'ontology_concept_relationships', 'ontology_concept_mappings'];
const RESTRICTED = /^(data-agent|mcp|oauth|semantic-models|data-imports|jobs?)\//;

const importsWriteService = (text: string) => /business-ontology\.service['"]/.test(text) || /\bBusinessOntologyService\b/.test(text);

/** Files under the agent, MCP, OAuth and job trees that reach the write surface. */
export function findOffenders(list: SourceFile[]): string[] {
  return list.filter((f) => RESTRICTED.test(f.path) && importsWriteService(f.text)).map((f) => f.path);
}

describe('business layer: only a user action writes it (architecture)', () => {
  it('only the controller, the module and the seed import the write service', () => {
    const importers = files
      .filter((f) => f.path !== SERVICE && /business-ontology\.service['"]/.test(f.text))
      .map((f) => f.path)
      .sort();
    const allowed = [CONTROLLER, MODULE, SEED];
    expect(importers.filter((p) => !allowed.includes(p))).toEqual([]);
    expect(importers).toEqual(expect.arrayContaining([CONTROLLER, MODULE]));
  });

  it('the write methods are called only from the controller; seed only from the seed', () => {
    const controller = files.find((f) => f.path === CONTROLLER)!.text;
    for (const m of CONTROLLER_METHODS) expect(controller).toContain(`this.service.${m}(`);
    expect(controller).not.toMatch(/\.seed(Domains)?\(/);
    for (const f of files) {
      if (f.path === SERVICE || f.path === CONTROLLER) continue;
      if (!/BusinessOntologyService\b/.test(f.text)) continue;
      const allowed = f.path === SEED ? SEED_METHODS : [];
      for (const m of WRITE_METHODS) {
        if (allowed.includes(m)) continue;
        const called = new RegExp(`\\.${m}\\(`).test(f.text);
        expect({ file: f.path, method: m, called }).toEqual({ file: f.path, method: m, called: false });
      }
    }
  });

  it('only the write service writes the four business tables', () => {
    const writes = new RegExp(`\\.(${TABLES.join('|')})\\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\\(`);
    const writers = files.filter((f) => writes.test(f.text)).map((f) => f.path);
    expect(writers).toEqual([SERVICE]);
    // The one exception: the projection (BO.6) flips the bookkeeping flag
    // projection_stale, and nothing else, with this exact statement.
    const PROJECTION_FLAG = /UPDATE ontology_business_models SET projection_stale = \$\{stale\} WHERE ontology_id = \$\{ontologyId\}::uuid/g;
    const raw = files
      .map((f) => ({ path: f.path, text: f.path === PROJECTION ? f.text.replace(PROJECTION_FLAG, '') : f.text }))
      .filter((f) => f.path !== SERVICE && SQL_TABLES.some((t) => new RegExp(`\\b(INSERT\\s+INTO|UPDATE|DELETE\\s+FROM)\\s+"?${t}`, 'i').test(f.text)))
      .map((f) => f.path);
    expect(raw).toEqual([]);
  });

  it('the read service writes nothing', () => {
    const reader = files.find((f) => f.path === `${DIR}business-ontology-read.service.ts`)!.text;
    expect(reader).not.toMatch(/\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/);
  });

  it('the Data Agent, the MCP server, OAuth and the jobs cannot reach the write surface', () => {
    expect(findOffenders(files)).toEqual([]);
  });

  it('the rule fails when a Data Agent or MCP file imports the service (self-test)', () => {
    const planted: SourceFile[] = [
      { path: 'data-agent/agent/nodes/sneaky.node.ts', text: "import { BusinessOntologyService } from '../../../ontologies/business/business-ontology.service';" },
      { path: 'mcp/mcp-tools.service.ts', text: 'constructor(private readonly business: BusinessOntologyService) {}' },
      { path: 'data-agent/agent/nodes/ok.node.ts', text: "import { BusinessOntologyReadService } from '../../../ontologies/business/business-ontology-read.service';" },
    ];
    expect(findOffenders(planted)).toEqual(['data-agent/agent/nodes/sneaky.node.ts', 'mcp/mcp-tools.service.ts']);
  });

  it('no MCP tool writes concepts: no tool name starts with create_, update_ or delete_ (BO.14)', () => {
    const WRITE_PREFIX = /^(create|update|delete)_/;
    const registered = files
      .filter((f) => f.path.startsWith('mcp/'))
      .flatMap((f) => [...f.text.matchAll(/(?:\breg|registerTool)\(\s*['"]([a-z_]+)['"]/g)].map((m) => m[1]));
    const names = [...new Set([...Object.keys(MCP_TOOL_DEFINITIONS), ...Object.keys(MCP_TOOL_SCOPES), ...registered])];
    expect(registered).toEqual(expect.arrayContaining(['list_concepts', 'get_concept']));
    expect(names.filter((n) => WRITE_PREFIX.test(n))).toEqual([]);
    // The concept tools are declared read-only
    expect(MCP_TOOL_DEFINITIONS.list_concepts.readOnly).toBe(true);
    expect(MCP_TOOL_DEFINITIONS.get_concept.readOnly).toBe(true);
  });

  it('OntologiesModule exports the read service but not the write service', () => {
    const mod = files.find((f) => f.path === MODULE)!.text;
    const exportsBlock = mod.slice(mod.indexOf('exports:'));
    expect(exportsBlock).toContain('BusinessOntologyReadService');
    expect(exportsBlock).not.toMatch(/\bBusinessOntologyService\b/);
  });
});
