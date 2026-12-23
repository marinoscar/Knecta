import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * OD.6 (#574, epic #565): the Ontology Doctor reads only.
 *
 * Checked on the source:
 * - nothing under ontologies/doctor/ imports the business write service, a
 *   semantic model write service, the ontology or verified query services, or
 *   a model (LLM) client;
 * - it writes only its own tables (and audit rows): no Prisma write of
 *   another table, no raw statement that changes another table, no graph write;
 * - no MCP tool or OAuth code imports the Doctor; the Data Agent reads it
 *   through DoctorReadService only, in the files of `DATA_AGENT_ALLOWED`.
 *
 * The finder functions have self-tests with planted files, so a rule that stops
 * matching fails.
 */
const SRC = join(__dirname, '..', '..', 'src');
const DIR = 'ontologies/doctor/';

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

/** Without comments, which may name what the code must not use. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const files: SourceFile[] = sourceFiles(SRC).map((path) => ({
  path: relative(SRC, path).replace(/\\/g, '/'),
  text: code(readFileSync(path, 'utf8')),
}));
const doctor = files.filter((f) => f.path.startsWith(DIR));

/** Every module specifier a file imports, requires or re-exports. */
const imports = (text: string): string[] =>
  [...text.matchAll(/(?:\bfrom|\brequire\(|\bimport\(|^\s*import)\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]);

const FORBIDDEN_IMPORTS: readonly RegExp[] = [
  // Business layer: only the read service
  /business\/business-(ontology|seed)\.service$/,
  /business\/business-projection\.service$/,
  /domain-suggestion/,
  // Semantic models: no service that writes one, and no agent
  /semantic-models\.service$/,
  /semantic-models\/(elements|regeneration|import|domains|suggestions|runs)\/[^/]*\.service$/,
  /semantic-models\/agent\/(nodes|agent|graph)/,
  // Ontologies and verified queries
  /(^|\/)ontologies\.service$/,
  /neo-ontology\.service$/,
  /verified-quer(y|ies)[^/]*\.service$/,
  /value-index[^/]*\.service$/,
  // No model call
  /(^|\/)llm(\/|\.|-)/,
  /embedding/i,
  /langchain|openai|anthropic/i,
];

const FORBIDDEN_NAMES =
  /\b(BusinessOntologyService|BusinessSeedService|SemanticModelsService|OntologiesService|VerifiedQueriesService|LlmService|EmbeddingService)\b/;

const OWN_TABLES = ['ontologyDoctorRun', 'ontologyDoctorFinding', 'ontologyDoctorAcknowledgement', 'ontologyDoctorSchedule'];
const PRISMA_WRITE = /\.(\w+)\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\(/g;
const SQL_WRITE = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?|ALTER\s+TABLE|DROP\s+TABLE)\s+(?:ONLY\s+)?"?([a-z_]+)"?/g;

function forbiddenImports(list: SourceFile[]): string[] {
  return list.flatMap((f) => [
    ...imports(f.text)
      .filter((spec) => FORBIDDEN_IMPORTS.some((rule) => rule.test(spec)))
      .map((spec) => `${f.path}: ${spec}`),
    ...(FORBIDDEN_NAMES.test(f.text) ? [`${f.path}: ${FORBIDDEN_NAMES.exec(f.text)![1]}`] : []),
  ]);
}

/** Writes that are not of the Doctor's own tables. An audit row may only be created. */
function foreignWrites(list: SourceFile[]): string[] {
  return list.flatMap((f) => {
    const prisma = [...f.text.matchAll(PRISMA_WRITE)]
      // `tx.ontologyDoctorFinding.createMany`, `this.prisma.x.update`; a Map or Set `.delete` has no model before it
      .filter((m) => new RegExp(`(prisma|tx)\\s*\\.\\s*${m[1]}\\s*\\.\\s*${m[2]}\\($`).test(f.text.slice(0, m.index! + m[0].length)))
      .filter((m) => !OWN_TABLES.includes(m[1]) && !(m[1] === 'auditEvent' && m[2] === 'create'))
      .map((m) => `${f.path}: ${m[1]}.${m[2]}`);
    const sql = [...f.text.matchAll(SQL_WRITE)]
      .filter((m) => !m[2].startsWith('ontology_doctor_'))
      .map((m) => `${f.path}: ${m[1]} ${m[2]}`);
    const graph = /\b(writeTransaction|executeWrite)\b|\b(MERGE|DETACH DELETE)\b/.test(f.text) ? [`${f.path}: graph write`] : [];
    return [...prisma, ...sql, ...graph];
  });
}

const DOCTOR_IMPORT = /ontologies\/doctor\/|(^|\/)doctor\/|ontology-doctor|doctor-(run|read)\.service/;
const READ_SERVICE = /^(\.\.\/)+ontologies\/doctor\/doctor-read\.service$/;

/**
 * OD.17 (#585): the source changes guard of the Data Agent. The only files of
 * these trees that may import the Doctor, each with the one module it may import
 * (see also data-agent-doctor-imports.spec.ts).
 */
const DATA_AGENT_ALLOWED: Readonly<Record<string, RegExp>> = {
  'data-agent/agent/agent.service.ts': READ_SERVICE,
  'data-agent/agent/utils/source-changes.ts': READ_SERVICE,
  'data-agent/data-agent.module.ts': /^(\.\.\/)+ontologies\/doctor\/ontology-doctor\.module$/,
};

/** Files of the trees that must not reach the Doctor, or reach more of it than they may. */
function doctorImporters(list: SourceFile[]): string[] {
  return list
    .filter((f) => /^(mcp|oauth|data-agent)\//.test(f.path))
    .filter((f) => imports(f.text).some((spec) => DOCTOR_IMPORT.test(spec) && !DATA_AGENT_ALLOWED[f.path]?.test(spec)))
    .map((f) => f.path);
}

describe('Ontology Doctor: it reads only (architecture)', () => {
  it('finds the Doctor sources', () => {
    expect(doctor.map((f) => f.path)).toEqual(
      expect.arrayContaining([`${DIR}doctor-run.service.ts`, `${DIR}doctor.controller.ts`, `${DIR}checks/warehouse-checks.ts`]),
    );
  });

  it('imports no write service of a model, ontology, business layer or verified query, and no model client', () => {
    expect(forbiddenImports(doctor)).toEqual([]);
  });

  it('writes only its own tables and audit rows', () => {
    expect(foreignWrites(doctor)).toEqual([]);
    // The rule sees the writes there are
    const own = doctor.flatMap((f) => [...f.text.matchAll(PRISMA_WRITE)].map((m) => m[1]));
    expect(own).toEqual(expect.arrayContaining(['ontologyDoctorRun', 'ontologyDoctorFinding', 'auditEvent']));
  });

  it('is imported by no MCP tool or OAuth code, and by the Data Agent only for DoctorReadService', () => {
    expect(doctorImporters(files)).toEqual([]);
  });

  it('only the Doctor writes its tables', () => {
    const writes = new RegExp(`(prisma|tx)\\s*\\.\\s*(${OWN_TABLES.join('|')})\\s*\\.\\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\\(`);
    expect(files.filter((f) => writes.test(f.text) && !f.path.startsWith(DIR)).map((f) => f.path)).toEqual([]);
  });

  it('the import rules fail on planted files (self-test)', () => {
    const planted = [
      "import { BusinessOntologyService } from '../business/business-ontology.service';",
      "import { SemanticModelsService } from '../../semantic-models/semantic-models.service';",
      "import { X } from '../../semantic-models/elements/elements.service';",
      "const s = require('../ontologies.service');",
      "import { VerifiedQueriesService } from '../../data-agent/verified-queries/verified-queries.service';",
      "import { LlmService } from '../../llm/llm.service';",
    ].map((text, i) => ({ path: `${DIR}planted-${i}.ts`, text }));

    expect(new Set(forbiddenImports(planted).map((o) => o.split(':')[0])).size).toBe(planted.length);
    expect(forbiddenImports([{ path: `${DIR}ok.ts`, text: "import { R } from '../business/business-ontology-read.service';" }])).toEqual([]);
  });

  it('the write rules fail on planted files (self-test)', () => {
    const planted = [
      'await this.prisma.semanticModel.update({ where, data });',
      'await this.prisma.dataAgentVerifiedQuery.updateMany({ data });',
      'await tx.ontologyConcept.delete({ where });',
      'await this.prisma.auditEvent.deleteMany({});',
      'await this.prisma.$executeRaw(Prisma.sql`UPDATE ontologies SET status = 1`);',
      'await this.neo.writeTransaction(work);',
    ].map((text, i) => ({ path: `${DIR}planted-${i}.ts`, text }));

    expect(foreignWrites(planted)).toHaveLength(planted.length);
    const allowed =
      'await this.prisma.auditEvent.create({ data }); await tx.ontologyDoctorFinding.createMany({ data }); this.active.delete(id); `UPDATE ontology_doctor_runs SET x = 1`';
    expect(foreignWrites([{ path: `${DIR}ok.ts`, text: allowed }])).toEqual([]);
  });

  it('the importer rule fails on planted files (self-test)', () => {
    const planted: SourceFile[] = [
      { path: 'mcp/tool.ts', text: "import { DoctorReadService } from '../ontologies/doctor/doctor-read.service';" },
      { path: 'data-agent/agent/nodes/n.ts', text: "import { x } from '../../../ontologies/doctor/verdict';" },
      { path: 'oauth/o.ts', text: "import { OntologyDoctorModule } from '../ontologies/doctor/ontology-doctor.module';" },
    ];

    expect(doctorImporters(planted)).toEqual(planted.map((f) => f.path));
  });

  it('the importer rule allows the listed Data Agent imports and nothing more (self-test)', () => {
    const readService = "import { DoctorReadService } from '../../ontologies/doctor/doctor-read.service';";
    const module = "import { OntologyDoctorModule } from '../ontologies/doctor/ontology-doctor.module';";
    const allowed: SourceFile[] = [
      { path: 'data-agent/agent/agent.service.ts', text: readService },
      { path: 'data-agent/agent/utils/source-changes.ts', text: "import type { B } from '../../../ontologies/doctor/doctor-read.service';" },
      { path: 'data-agent/data-agent.module.ts', text: module },
    ];
    expect(doctorImporters(allowed)).toEqual([]);

    // Another file, also with the allowed imports
    const otherFiles: SourceFile[] = [
      { path: 'data-agent/data-agent.service.ts', text: "import { R } from '../ontologies/doctor/doctor-read.service';" },
      { path: 'data-agent/agent/nodes/n.ts', text: "import { R } from '../../../ontologies/doctor/doctor-read.service';" },
      { path: 'data-agent/other.module.ts', text: module },
      { path: 'mcp/mcp.module.ts', text: module },
      { path: 'oauth/o.ts', text: "import { R } from '../ontologies/doctor/doctor-read.service';" },
    ];
    expect(doctorImporters(otherFiles)).toEqual(otherFiles.map((f) => f.path));

    // Another Doctor module in an allowed file, also next to the allowed import
    const otherModules: SourceFile[] = [
      { path: 'data-agent/agent/agent.service.ts', text: `${readService}\nimport { D } from '../../ontologies/doctor/doctor-run.service';` },
      { path: 'data-agent/agent/utils/source-changes.ts', text: "import { v } from '../../../ontologies/doctor/verdict';" },
      { path: 'data-agent/data-agent.module.ts', text: `${module}\nimport { R } from '../ontologies/doctor/doctor-read.service';` },
      { path: 'data-agent/agent/agent.service.ts', text: "const m = require('../../ontologies/doctor/ontology-doctor.module');" },
    ];
    expect(doctorImporters(otherModules)).toEqual(otherModules.map((f) => f.path));
  });
});
