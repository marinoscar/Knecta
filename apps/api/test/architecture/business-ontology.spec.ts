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
// OSL.11 (#1514): the package import's controller gives its job the one write, `importLayer`, as the person who imports
const PACKAGE = 'ontologies/package/ontology-package-import.controller.ts';
const SEED = `${DIR}business-seed.service.ts`;
const SEED_METHODS = ['seed', 'seedDomains'];
const WRITE_METHODS = [
  'createConcept',
  'replaceConcept',
  'deleteConcept',
  'putConceptMapping',
  'importLayer',
  'importWorkbook',
  // SMQ.20 (#483): domains
  'assignDomain',
  'renameDomain',
  'removeDomain',
  // OSD.3 (#1291): domains of their own
  'addDomain',
  'describeDomain',
  // CH.8 (#1169): restores of change history
  'restoreElement',
  'restoreLayer',
  // BF.3 (#1230): a concept from a form
  'composeConcept',
  'recomposeConcept',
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

/** `loadLayer` reads every concept of an ontology: too much for one MCP call or one Data Agent run (#732). */
const NARROW_READERS = /^(mcp|data-agent)\//;

export function findWholeLayerReaders(list: SourceFile[]): string[] {
  return list.filter((f) => NARROW_READERS.test(f.path) && /\bloadLayer\b/.test(f.text)).map((f) => f.path);
}

describe('MCP and the Data Agent never read the whole business layer (architecture, #732)', () => {
  it('no file under mcp/ or data-agent/ uses loadLayer', () => {
    // The walk must see both trees, or the rule would pass on nothing
    for (const tree of ['mcp/', 'data-agent/']) expect(files.some((f) => f.path.startsWith(tree))).toBe(true);
    expect(findWholeLayerReaders(files)).toEqual([]);
  });

  it('the rule fails when one does (self-test)', () => {
    const planted: SourceFile[] = [
      { path: 'mcp/mcp-tools.service.ts', text: 'const l = await this.businessRead.loadLayer(id);' },
      { path: 'data-agent/agent/research/graph.ts', text: "readService: Pick<BusinessOntologyReadService, 'loadLayer'>;" },
      { path: 'ontologies/doctor/doctor-inputs.service.ts', text: 'this.business.loadLayer(ontologyId)' },
      { path: 'data-agent/agent/research/scope.node.ts', text: 'readService.getConceptStatuses(id, names, model)' },
    ];
    expect(findWholeLayerReaders(planted)).toEqual(['mcp/mcp-tools.service.ts', 'data-agent/agent/research/graph.ts']);
  });
});

describe('business layer: only a user action writes it (architecture)', () => {
  it('only the controller, the module and the seed import the write service', () => {
    const importers = files
      .filter((f) => f.path !== SERVICE && /business-ontology\.service['"]/.test(f.text))
      .map((f) => f.path)
      .sort();
    const allowed = [CONTROLLER, MODULE, SEED, PACKAGE];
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
      const allowed = f.path === SEED ? SEED_METHODS : f.path === PACKAGE ? ['importLayer'] : [];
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
    // The rows of an ontology that is being deleted go with it (#747); ontology-deletion.spec.ts proves that this file only deletes
    expect(writers.sort()).toEqual([SERVICE, 'ontologies/deletion/deletion-rows.ts']);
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
    for (const name of ['business-ontology-read.service.ts', 'business-concept-reads.ts']) {
      const reader = files.find((f) => f.path === `${DIR}${name}`)!.text;
      expect(reader).not.toMatch(/\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/);
      expect(reader).not.toMatch(/\$executeRaw/);
    }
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

  it('no MCP tool writes concepts: no tool name starts with create_, update_, delete_ or restore_ (BO.14, CH.8)', () => {
    const WRITE_PREFIX = /^(create|update|delete|restore)_/;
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

  describe('domains (SMQ.20, #483): no model output writes a concept or a domain', () => {
    const SUGGESTION_FILES = [`${DIR}domain-suggestion.service.ts`, `${DIR}domain-suggestion.ts`];
    const PRISMA_WRITE = /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/;

    /** Files that read the suggestion and also reach the write surface or write a table. */
    const suggestionOffenders = (list: SourceFile[]): string[] =>
      list
        .filter((f) => SUGGESTION_FILES.includes(f.path))
        .filter((f) => {
          if (importsWriteService(f.text)) return true;
          // The one write the suggestion service makes is its own audit event
          const withoutAudit = f.text.replace(/this\.prisma\.auditEvent\.create\(/g, '');
          return PRISMA_WRITE.test(withoutAudit.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''));
        })
        .map((f) => f.path);

    it('the seed methods are exactly seed and seedDomains, and only the seed service calls them', () => {
      expect(SEED_METHODS).toEqual(['seed', 'seedDomains']);
      const callers = files.filter((f) => f.path !== SERVICE && SEED_METHODS.some((m) => new RegExp(`\\.${m}\\(`).test(f.text)) && /BusinessOntologyService\b/.test(f.text));
      expect(callers.map((f) => f.path)).toEqual([SEED]);
      const controller = files.find((f) => f.path === CONTROLLER)!.text;
      for (const m of CONTROLLER_METHODS) expect(controller).toContain(`this.service.${m}(`);
      for (const m of SEED_METHODS) expect(controller).not.toContain(`this.service.${m}(`);
      expect(CONTROLLER_METHODS).toEqual(expect.arrayContaining(['assignDomain', 'renameDomain', 'removeDomain']));
    });

    it('the suggestion service and its pure module exist, do not import the write service and call no Prisma create, update, delete or upsert', () => {
      for (const path of SUGGESTION_FILES) expect(files.find((f) => f.path === path)).toBeDefined();
      expect(files.filter((f) => SUGGESTION_FILES.includes(f.path)).filter((f) => importsWriteService(f.text)).map((f) => f.path)).toEqual([]);
      expect(suggestionOffenders(files)).toEqual([]);
      const pure = files.find((f) => f.path === `${DIR}domain-suggestion.ts`)!.text;
      expect(pure).not.toMatch(/prisma|PrismaService/i);
      const service = files.find((f) => f.path === `${DIR}domain-suggestion.service.ts`)!.text;
      expect(service).toMatch(/BusinessOntologyReadService/);
      expect([...service.matchAll(/this\.prisma\.(\w+)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/g)].map((m) => `${m[1]}.${m[2]}`)).toEqual(['auditEvent.create']);
    });

    it('the suggestion rule fails when suggestion code imports the write service or writes a table (self-test)', () => {
      const planted: SourceFile[] = [
        { path: SUGGESTION_FILES[0], text: "import { BusinessOntologyService } from './business-ontology.service';" },
        { path: SUGGESTION_FILES[1], text: 'await this.prisma.ontologyConcept.update({ where, data });' },
        { path: 'ontologies/business/other.ts', text: 'constructor(private readonly s: BusinessOntologyService) {}' },
      ];
      expect(suggestionOffenders(planted)).toEqual(SUGGESTION_FILES);
      const audit: SourceFile[] = [{ path: SUGGESTION_FILES[0], text: 'await this.prisma.auditEvent.create({ data });' }];
      expect(suggestionOffenders(audit)).toEqual([]);
    });

    it('the Data Agent, the MCP server and OAuth do not import the suggestion code', () => {
      const importers = files.filter((f) => /^(data-agent|mcp|oauth)\//.test(f.path) && /domain-suggestion/.test(f.text)).map((f) => f.path);
      expect(importers).toEqual([]);
      // and only the controller and the module use it
      const users = files.filter((f) => /domain-suggestion(\.service)?['"]/.test(f.text)).map((f) => f.path).sort();
      expect(users).toEqual([`${DIR}business-ontology.controller.ts`, `${DIR}domain-suggestion.service.ts`, MODULE].sort());
    });

    it('no MCP tool writes or even names domains', () => {
      const names = [...new Set([...Object.keys(MCP_TOOL_DEFINITIONS), ...Object.keys(MCP_TOOL_SCOPES)])];
      expect(names.filter((n) => /domain/i.test(n))).toEqual([]);
      expect(names.filter((n) => /^(create|update|delete|assign|rename|remove|suggest)_/.test(n))).toEqual([]);
      const mcp = files.filter((f) => f.path.startsWith('mcp/'));
      for (const f of mcp) {
        expect({ file: f.path, mentions: /domains\/(assign|rename|remove|suggest)|assignDomain|renameDomain|removeDomain|seedDomains/.test(f.text) }).toEqual({ file: f.path, mentions: false });
      }
    });

    it('the domain routes are written through the write service from the controller only', () => {
      const controller = files.find((f) => f.path === CONTROLLER)!.text;
      expect(controller).toContain("@Post('domains/assign')");
      expect(controller).toContain('this.service.assignDomain(');
      const others = files.filter((f) => f.path !== SERVICE && f.path !== CONTROLLER && /\b(assignDomain|renameDomain|removeDomain)\(/.test(f.text)).map((f) => f.path);
      expect(others).toEqual([]);
    });
  });

  it('OntologiesModule exports the read service but not the write service', () => {
    const mod = files.find((f) => f.path === MODULE)!.text;
    const exportsBlock = mod.slice(mod.indexOf('exports:'));
    expect(exportsBlock).toContain('BusinessOntologyReadService');
    expect(exportsBlock).not.toMatch(/\bBusinessOntologyService\b/);
  });
});

/** BF.9 (#1236): a person connects data and confirms the matches; nothing else reaches these services. */
export function findConnectOffenders(list: SourceFile[]): string[] {
  return list
    .filter((f) => RESTRICTED.test(f.path) && /mapping-suggestions\/|\bMappingSuggestionService\b|\bapplyMappings\b|\bconnectSemanticModel\b|\bclaimConnection\b/.test(f.text))
    .map((f) => f.path);
}

describe('Data for an ontology is a person\'s action (architecture, BF.9, #1236)', () => {
  const SUGGESTIONS = `${DIR}mapping-suggestions/`;
  const usersOf = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path).sort();

  it('no MCP tool, agent code, OAuth code or job connects a model, suggests matches or applies them', () => {
    expect(findConnectOffenders(files)).toEqual([]);
    const names = [...new Set([...Object.keys(MCP_TOOL_DEFINITIONS), ...Object.keys(MCP_TOOL_SCOPES)])];
    expect(names.filter((n) => /mapping|^(connect|apply|suggest)_/.test(n))).toEqual([]);
    const jobs = files.filter((f) => /\.task\.ts$|^common\/jobs\//.test(f.path));
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.filter((f) => /\bconnectSemanticModel\b|\bapplyMappings\b|\bMappingSuggestionService\b/.test(f.text))).toEqual([]);
  });

  it('the rule fails when one does (self-test)', () => {
    const planted: SourceFile[] = [
      { path: 'mcp/mcp-tools.service.ts', text: 'await this.ontologies.connectSemanticModel(id, modelId, userId);' },
      { path: 'data-agent/agent/graph.ts', text: "import { MappingSuggestionService } from '../../ontologies/business/mapping-suggestions/mapping-suggestion.service';" },
      { path: 'jobs/connect.ts', text: 'this.business.applyMappings(id, items, 1, userId)' },
      { path: 'ontologies/ontologies.controller.ts', text: 'this.ontologies.connectSemanticModel(id, modelId, userId)' },
    ];
    expect(findConnectOffenders(planted)).toEqual(['mcp/mcp-tools.service.ts', 'data-agent/agent/graph.ts', 'jobs/connect.ts']);
  });

  it('each step has one caller', () => {
    expect(usersOf(/\.applyMappings\(/)).toEqual([CONTROLLER]);
    expect(usersOf(/\bMappingSuggestionService\b/)).toEqual([CONTROLLER, `${SUGGESTIONS}mapping-suggestion.service.ts`, MODULE].sort());
    // OSL.11 (#1514): the package import connects the model it has just made, as the person who imports; its controller gives the call to its job
    expect(usersOf(/\.connectSemanticModel\(/)).toEqual(
      [SEED, 'ontologies/ontologies.controller.ts', 'ontologies/ontologies.service.ts', PACKAGE, 'ontologies/package/ontology-package-import.service.ts'].sort(),
    );
    expect(usersOf(/\.claimConnection\(/)).toEqual(['ontologies/ontologies.service.ts']);
  });

  it('the suggestions write nothing, and call no model and no data source', () => {
    const own = files.filter((f) => f.path.startsWith(SUGGESTIONS));
    expect(own.length).toBeGreaterThan(2);
    for (const f of own) {
      expect({ file: f.path, service: importsWriteService(f.text) }).toEqual({ file: f.path, service: false });
      expect({ file: f.path, writes: TABLES.some((t) => new RegExp(`\\.${t}\\b`).test(f.text)) || /\bwriteTransaction\b|\$executeRaw/.test(f.text) }).toEqual({ file: f.path, writes: false });
      expect({ file: f.path, reaches: /from '[^']*(\/llm\/|\/embedding\/|\/connections\/|\/discovery\/|data-agent)/.test(f.text) }).toEqual({ file: f.path, reaches: false });
    }
  });
});
