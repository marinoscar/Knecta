/**
 * A package becomes a new semantic model and a new ontology (OSL.11, #1514;
 * `docs/specs/ONTOLOGY.md`, "Package"): it is read, checked on the
 * connections a person chooses, and imported, each as a background job on one
 * row. Nothing that exists is changed. The import records its steps: what is
 * made is stored in the transaction that makes it, so that going on after a
 * stop never makes a second one.
 *
 * Only the person who uploaded a package sees it. Its names and texts are never
 * logged or audited. The writes of the business layer are given by the
 * controller: this service reaches no write service of it.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { AccessService } from '../../access/access.service';
import { assertAiBudget } from '../../ai-usage/ai-usage-context';
import { TOKEN_BUDGET_EXCEEDED } from '../../ai-usage/token-budget.exception';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { JobRunner } from '../../common/jobs/job-runner';
import { isFinished, resumeSteps } from '../../common/jobs/job-steps';
import { PrismaService } from '../../prisma/prisma.service';
import { readRequestDocument, type SourceCheck } from '../../semantic-models/interchange/import-checks';
import { ModelFromFileService, type NewModelResult } from '../../semantic-models/interchange/model-from-file.service';
import { SemanticModelsService } from '../../semantic-models/semantic-models.service';
import type { NotFittingLink } from '../business/data-links';
import { isRunning } from '../build/ontology-build.service';
import { OntologiesService } from '../ontologies.service';
import { inspectPackage, mappingsOf, ontologyOf, packageLinks, type PackageInspection, type PackageLinks, type PackageProblem } from './package-check';
import { PackageProcess } from './package-process';
import { looksLikeZip, type PackageContent } from './package-read';
import type { PackageManifest } from './package-format';
import {
  IMPORT_STEPS_WITHOUT_MODEL,
  PACKAGE_STEPS,
  PackageImportJobs,
  PackageJob,
  PackageJobError,
  packageProgress,
  PROGRESS_SELECT,
  type PackageStepKey,
} from './ontology-package-import.job';
import type { PackageCheckBodyDto } from './ontology-package-import.dto';
import type { PackageImportView } from './ontology-package-import.responses';

/** Packages with a file one person may have at once. */
export const PACKAGES_PER_PERSON = 5;
/** The file goes this long after the last check or import of its package. */
export const PACKAGE_FILE_KEPT_MS = 24 * 60 * 60 * 1000;
/** How often the build of the new ontology is looked at. */
const BUILD_POLL_MS = 500;
const FILE_NAME_MAX = 200;

/** The writes of the business layer, given by the controller. */
export interface PackageWrites {
  importConcepts(
    ontologyId: string,
    request: { mode: 'replace' | 'merge'; ontology: Record<string, unknown>; mapping?: Record<string, unknown>; dataLinks: 'use_fitting' | 'leave_out' },
    person: PersonActor,
  ): Promise<{ notFitting: NotFittingLink[] }>;
  connectSemanticModel(ontologyId: string, semanticModelId: string, person: PersonActor): Promise<unknown>;
}

export interface PackageSourceResult {
  sourceKey: string;
  connectionId: string;
  connectionName: string;
  status: 'checked' | 'could_not_be_checked';
  /** Why it could not be checked. */
  code: string | null;
  tables: number;
  found: number;
  missing: { dataset: string; source: string }[];
  unchecked: { dataset: string; reason: string }[];
}

export interface PackageCheckReport {
  passed: boolean;
  sources: PackageSourceResult[];
  problems: PackageProblem[];
  warnings: string[];
  links: PackageLinks;
}

export interface PackageReport {
  read?: PackageInspection;
  check?: PackageCheckReport;
  import?: { linksLeftOut: NotFittingLink[] };
}

type SourceMap = Record<string, { connectionId: string; database: string | null }>;

const json = (value: unknown) => value as Prisma.InputJsonValue;

const VIEW_SELECT = {
  ...PROGRESS_SELECT,
  id: true,
  fileName: true,
  manifest: true,
  report: true,
  ontologyName: true,
  modelName: true,
  sourceMap: true,
  checkedAt: true,
  semanticModelId: true,
  ontologyId: true,
  createdAt: true,
} satisfies Prisma.OntologyPackageImportSelect;

const conflict = (code: string, message: string, details?: Record<string, unknown>) =>
  new ConflictException({ code, message, ...(details ? { details } : {}) });

const running = () => conflict('PACKAGE_JOB_RUNNING', 'A job of this package is running');
const fileGone = () => conflict('PACKAGE_FILE_GONE', 'The file of this package is not kept any more. Upload it again.');

@Injectable()
export class OntologyPackageImportService {
  private readonly jobs: PackageImportJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly ontologies: OntologiesService,
    private readonly models: SemanticModelsService,
    private readonly modelFromFile: ModelFromFileService,
    private readonly reader: PackageProcess,
    @Optional() runner?: JobRunner,
  ) {
    this.jobs = new PackageImportJobs(prisma, runner ?? new JobRunner());
  }

  // ─── Routes ───────────────────────────────────────────────────────────────

  async upload(file: { bytes: Buffer; name: string }, person: PersonActor): Promise<PackageImportView> {
    if (!looksLikeZip(file.bytes)) {
      throw new BadRequestException({ code: 'PACKAGE_UNREADABLE', message: 'Only a package (.knecta.zip) can be imported' });
    }
    const userId = person.id;
    const token = randomUUID();
    const stored = PACKAGE_STEPS.read.initial();
    const row = await this.prisma.$transaction(async (tx) => {
      // Uploads of one person are counted one after the other, on every server
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ontology_package:${userId}`}))`;
      const count = await tx.ontologyPackageImport.count({ where: { userId, OR: [{ file: { not: null } }, { status: 'running' }] } });
      if (count >= PACKAGES_PER_PERSON) {
        throw conflict('PACKAGE_LIMIT', `You have ${PACKAGES_PER_PERSON} packages stored. Delete one first.`, { max: PACKAGES_PER_PERSON });
      }
      return tx.ontologyPackageImport.create({
        data: {
          userId,
          file: file.bytes,
          fileName: [...file.name].slice(0, FILE_NAME_MAX).join(''),
          steps: json(stored),
          claimToken: token,
        },
        select: { id: true, startedAt: true },
      });
    });
    const job = this.jobs.held(row.id, userId, 'read', token, stored, row.startedAt);
    this.jobs.start(
      job,
      () => this.read(job),
      async (code) => {
        // A file that cannot be read is of no further use
        await job.end('failed', { errorCode: code, alongside: (tx) => tx.ontologyPackageImport.update({ where: { id: row.id }, data: { file: null }, select: { id: true } }) });
      },
    );
    return this.view(row.id, userId);
  }

  /** The view of one of your own packages; 404 for any other. It writes nothing. */
  async view(packageId: string, userId: string): Promise<PackageImportView> {
    // The row first, the file after it: a failing write clears the file and sets the status together, so 'failed' never comes with a file.
    const row = await this.prisma.ontologyPackageImport.findFirst({ where: { id: packageId, userId }, select: VIEW_SELECT });
    if (!row) throw this.notFound();
    const withFile = await this.prisma.ontologyPackageImport.count({ where: { id: packageId, userId, file: { not: null } } });
    const manifest = row.manifest as PackageManifest | null;
    const report = (row.report ?? {}) as PackageReport;
    const hasFile = withFile > 0;
    return {
      packageId: row.id,
      fileName: row.fileName,
      hasFile,
      phase: row.phase,
      status: row.status,
      errorCode: row.errorCode,
      progress: packageProgress(row),
      manifest: manifest && {
        exportedAt: manifest.exportedAt,
        ontology: { name: manifest.ontology.name, layerVersion: manifest.ontology.layerVersion, concepts: manifest.ontology.concepts },
        semanticModel: manifest.semanticModel && {
          name: manifest.semanticModel.name,
          tables: manifest.semanticModel.tables,
          sources: manifest.semanticModel.sources,
        },
        notIncluded: manifest.notIncluded,
      },
      sourceNames: report.read?.sourceNames ?? [],
      problems: report.read?.problems ?? [],
      links: report.read?.links ?? null,
      choices:
        row.ontologyName === null ? null : { ontologyName: row.ontologyName, modelName: row.modelName, sourceMap: (row.sourceMap ?? {}) as SourceMap },
      check: report.check ? { ...report.check, passed: row.checkedAt !== null, checkedAt: row.checkedAt?.toISOString() ?? null } : null,
      linksLeftOut: report.import?.linksLeftOut ?? [],
      semanticModelId: row.semanticModelId,
      ontologyId: row.ontologyId,
      canContinue: row.phase === 'import' && row.status === 'stopped' && hasFile,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async check(packageId: string, body: PackageCheckBodyDto, person: PersonActor): Promise<PackageImportView> {
    const row = await this.own(packageId, person.id);
    if (row.status === 'running') throw running();
    if (row.semanticModelId || row.ontologyId) {
      throw conflict('PACKAGE_IMPORT_STARTED', 'The import of this package has made items already. Continue it, or upload the file again.');
    }
    const manifest = row.manifest as PackageManifest | null;
    if (!manifest || (row.phase === 'read' && row.status !== 'completed')) throw conflict('PACKAGE_NOT_READ', 'The file of this package was not read');
    await this.assertFile(packageId);

    const hasModel = manifest.semanticModel !== null;
    const sourceMap: SourceMap = hasModel ? (body.sourceMap ?? {}) : {};
    let modelName: string | null = null;
    if (hasModel) {
      if (!body.modelName) throw new BadRequestException('modelName is required: the package has a semantic model');
      modelName = body.modelName;
      for (const { connectionId } of Object.values(sourceMap)) {
        if ((await this.access.levelOf(person, 'connection', connectionId)) === null) throw itemNotFound('connection', connectionId);
      }
      await this.models.assertNameFree(modelName);
    }
    await this.assertOntologyNameFree(body.ontologyName, person);

    const report = (row.report ?? {}) as PackageReport;
    const job = await this.jobs.claim(
      packageId,
      person.id,
      'check',
      PACKAGE_STEPS.check.initial(),
      { semanticModelId: null, ontologyId: null },
      { ontologyName: body.ontologyName, modelName, sourceMap: json(sourceMap), checkedAt: null, report: json({ read: report.read }) },
    );
    if (!job) throw running();
    this.jobs.start(
      job,
      () => this.runCheck(job),
      async (code) => void (await job.end('failed', { errorCode: code })),
    );
    return this.view(packageId, person.id);
  }

  async startImport(packageId: string, person: PersonActor, writes: PackageWrites): Promise<PackageImportView> {
    const row = await this.own(packageId, person.id);
    if (row.status === 'running') throw running();
    if (row.phase !== 'check' || row.status !== 'completed' || !row.checkedAt) {
      throw conflict('PACKAGE_NOT_CHECKED', 'Check the package with your choices first; only a passed check can be imported');
    }
    await this.assertFile(packageId);
    const hasModel = (row.manifest as PackageManifest).semanticModel !== null;
    if (hasModel) await assertAiBudget({ userId: person.id, feature: 'ontology_build' });
    const job = await this.jobs.claim(
      packageId,
      person.id,
      'import',
      PACKAGE_STEPS.import.initial(hasModel ? undefined : IMPORT_STEPS_WITHOUT_MODEL),
      { phase: 'check', status: 'completed', checkedAt: { not: null } },
    );
    if (!job) throw running();
    this.startImportJob(job, writes);
    return this.view(packageId, person.id);
  }

  /** Goes on after a stop, from the first step that is not done. */
  async resume(packageId: string, person: PersonActor, writes: PackageWrites): Promise<PackageImportView> {
    const row = await this.own(packageId, person.id);
    if (row.status === 'running') throw running();
    if (row.phase !== 'import' || row.status !== 'stopped') throw conflict('PACKAGE_NOT_STOPPED', 'Only a stopped import can be continued');
    await this.assertFile(packageId);
    if ((row.manifest as PackageManifest).semanticModel !== null) await assertAiBudget({ userId: person.id, feature: 'ontology_build' });
    const stored = resumeSteps(PACKAGE_STEPS.import.parse(row.steps));
    const job = await this.jobs.claim(packageId, person.id, 'import', stored, { phase: 'import', status: 'stopped' });
    if (!job) throw running();
    this.startImportJob(job, writes);
    return this.view(packageId, person.id);
  }

  /** Read and check stop at once; an import after the step that runs. */
  async cancel(packageId: string, userId: string): Promise<PackageImportView> {
    const row = await this.own(packageId, userId);
    const { count } = await this.prisma.ontologyPackageImport.updateMany({
      where: { id: packageId, userId, status: 'running' },
      data: { cancelRequestedAt: new Date() },
    });
    if (count === 0) throw conflict('PACKAGE_NOT_RUNNING', 'No job of this package is running');
    if (row.phase !== 'import') this.jobs.cancel(packageId);
    return this.view(packageId, userId);
  }

  /** Forgets the file and what was said about it. What the import made stays. */
  async remove(packageId: string, userId: string): Promise<void> {
    const { count } = await this.prisma.ontologyPackageImport.deleteMany({ where: { id: packageId, userId, status: { not: 'running' } } });
    if (count > 0) return;
    await this.own(packageId, userId);
    throw running();
  }

  /** Forgets the files that nobody used for a day. Safe to run on every server at once. */
  async purgeFiles(now = Date.now()): Promise<number> {
    const { count } = await this.prisma.ontologyPackageImport.updateMany({
      where: { status: { not: 'running' }, file: { not: null }, updatedAt: { lt: new Date(now - PACKAGE_FILE_KEPT_MS) } },
      data: { file: null },
    });
    return count;
  }

  // ─── Reading ──────────────────────────────────────────────────────────────

  private async read(job: PackageJob): Promise<void> {
    await job.stepStarted('open_package');
    let content: PackageContent;
    try {
      content = await this.contentOf(job);
    } catch (error) {
      if ((error as { code?: string }).code === 'PACKAGE_DAMAGED') {
        await job.stepEnded('open_package', 'done');
        await job.stepStarted('check_files');
      }
      throw error;
    }
    await job.stepEnded('open_package', 'done');
    await job.stepStarted('check_files');
    await job.stepEnded('check_files', 'done');
    await job.stepStarted('check_content');
    const inspection = await inspectPackage(content);
    const passed = inspection.problems.length === 0;
    if (passed) await job.stepEnded('check_content', 'done');
    await job.end(passed ? 'completed' : 'failed', {
      ...(passed ? {} : { errorCode: 'PACKAGE_INVALID' }),
      alongside: (tx) =>
        tx.ontologyPackageImport.update({
          where: { id: job.packageId },
          data: { manifest: json(content.manifest), report: json({ read: inspection }), ...(passed ? {} : { file: null }) },
          select: { id: true },
        }),
    });
  }

  // ─── Checking ─────────────────────────────────────────────────────────────

  private async runCheck(job: PackageJob): Promise<void> {
    const content = await this.contentOf(job);
    const row = await this.stateOf(job);
    const manifest = content.manifest;
    const sourceMap = row.sourceMap as SourceMap;
    const person = await this.personFor(job.userId, manifest.semanticModel !== null, sourceMap);

    let result: NewModelResult | null = null;
    await job.stepStarted('look_up_tables', manifest.semanticModel?.tables ?? 0);
    if (content.semanticModel) {
      const read = readRequestDocument({ document: content.semanticModel });
      result = await this.modelFromFile.createFromRead(read, { name: row.modelName!, sourceMap, dryRun: true }, person, {
        signal: job.signal,
        onTables: (done, total) => job.advance('look_up_tables', done, total),
      });
      await job.stepEnded('look_up_tables', 'done');
    } else {
      await job.skip('look_up_tables', 'not_needed');
    }

    await job.prove();
    const sources = result ? sourceResults(result) : [];
    if (result) await job.stepStarted('check_model');
    else await job.skip('check_model', 'not_needed');
    const problems: PackageProblem[] = (result?.problems ?? []).map((p) => ({
      document: 'semantic_model',
      severity: p.severity,
      code: p.code ?? null,
      message: p.message,
      path: p.pointer,
    }));
    if (result) await job.stepEnded('check_model', 'done');

    let links: PackageLinks = { total: 0, fit: 0, notFitting: [] };
    if (result && content.mapping) {
      await job.stepStarted('check_links');
      links = packageLinks(content, readRequestDocument({ document: content.semanticModel! }).document);
      await job.stepEnded('check_links', 'done');
    } else {
      await job.skip('check_links', 'not_needed');
    }

    const report = (row.report ?? {}) as PackageReport;
    const passed = !result || (result.valid && sources.every((s) => s.status === 'checked'));
    const check: PackageCheckReport = {
      passed,
      sources,
      problems,
      warnings: (result?.warnings ?? []).map((w) => w.message),
      links,
    };
    await job.end('completed', {
      alongside: (tx) =>
        tx.ontologyPackageImport.update({
          where: { id: job.packageId },
          data: { report: json({ ...report, check }), checkedAt: passed ? new Date() : null },
          select: { id: true },
        }),
    });
  }

  // ─── Importing ────────────────────────────────────────────────────────────

  private startImportJob(job: PackageJob, writes: PackageWrites): void {
    this.jobs.start(
      job,
      () => this.runImport(job, writes),
      // What was made stays, and going on starts at this step
      async (code) => void (await job.end('stopped', { errorCode: code })),
    );
  }

  private async runImport(job: PackageJob, writes: PackageWrites): Promise<void> {
    const content = await this.contentOf(job);
    const hasModel = content.manifest.semanticModel !== null;
    const stored = job.snapshot().steps;
    const before = await this.stateOf(job);
    const made = (key: PackageStepKey) => stored.some((s) => s.key === key && isFinished(s));
    // What a step made and a person deleted since cannot be built on
    if ((made('create_model') && !before.semanticModelId) || (made('create_ontology') && !before.ontologyId)) {
      throw new PackageJobError('PACKAGE_ITEM_DELETED');
    }

    let leftOut = ((before.report ?? {}) as PackageReport).import?.linksLeftOut ?? [];
    for (const step of stored) {
      if (isFinished(step)) continue;
      const { cancelRequestedAt, sourceMap } = await this.stateOf(job);
      if (cancelRequestedAt) {
        await job.end('stopped');
        return;
      }
      await job.prove();
      const person = await this.personFor(job.userId, hasModel, sourceMap as SourceMap);
      const key = step.key as PackageStepKey;
      await job.stepStarted(key);
      const state = await this.stateOf(job);
      switch (key) {
        case 'create_model':
          if (!state.semanticModelId) await this.createModel(job, content, state, person);
          break;
        case 'create_ontology':
          if (!state.ontologyId) await this.createOntology(job, content, state, person);
          break;
        case 'import_concepts': {
          const layer = await this.prisma.ontologyBusinessModel.findUnique({ where: { ontologyId: state.ontologyId! }, select: { version: true } });
          if (!layer || layer.version === 0) {
            await writes.importConcepts(state.ontologyId!, { mode: 'replace', ontology: content.ontology, dataLinks: 'leave_out' }, person);
          }
          break;
        }
        case 'connect_data':
          await this.connectData(job, state.ontologyId!, state.semanticModelId!, person, writes);
          break;
        case 'link_concepts': {
          if (!content.mapping || mappingsOf(content).length === 0) {
            await job.skip(key, 'not_needed');
            continue;
          }
          const written = await writes.importConcepts(
            state.ontologyId!,
            { mode: 'merge', ontology: content.ontology, mapping: content.mapping, dataLinks: 'use_fitting' },
            person,
          );
          leftOut = written.notFitting;
          break;
        }
      }
      await job.stepEnded(key, 'done');
    }

    const done = await this.stateOf(job);
    const concepts = ontologyOf(content).concepts;
    await job.end('completed', {
      alongside: async (tx) => {
        await tx.ontologyPackageImport.update({
          where: { id: job.packageId },
          data: { file: null, report: json({ ...((done.report ?? {}) as PackageReport), import: { linksLeftOut: leftOut } }) },
          select: { id: true },
        });
        await tx.auditEvent.create({
          data: {
            actorUserId: job.userId,
            action: 'ontology.package_imported',
            targetType: 'ontology',
            targetId: done.ontologyId!,
            meta: json({
              packageId: job.packageId,
              ontologyId: done.ontologyId,
              semanticModelId: done.semanticModelId,
              concepts: Array.isArray(concepts) ? concepts.length : 0,
              tables: content.manifest.semanticModel?.tables ?? 0,
              linksLeftOut: leftOut.length,
            }),
          },
        });
      },
    });
  }

  private async createModel(job: PackageJob, content: PackageContent, state: PackageState, person: PersonActor): Promise<void> {
    const read = readRequestDocument({ document: content.semanticModel! });
    await this.modelFromFile.createFromRead(
      read,
      { name: state.modelName!, sourceMap: state.sourceMap as SourceMap, ...(state.fileName ? { fileName: state.fileName } : {}) },
      person,
      {
        onCreated: async (tx, id) => {
          await job.proveIn(tx);
          await tx.ontologyPackageImport.update({ where: { id: job.packageId }, data: { semanticModelId: id }, select: { id: true } });
        },
      },
    );
  }

  private async createOntology(job: PackageJob, content: PackageContent, state: PackageState, person: PersonActor): Promise<void> {
    const description = ontologyOf(content).description;
    await this.ontologies.createInBackground(
      { name: state.ontologyName!, ...(typeof description === 'string' && description ? { description: description.slice(0, 1000) } : {}) },
      person,
      async (tx, id) => {
        await job.proveIn(tx);
        await tx.ontologyPackageImport.update({ where: { id: job.packageId }, data: { ontologyId: id }, select: { id: true } });
      },
    );
  }

  /**
   * Connects the model and waits for the build of the graph, showing its steps.
   * A build that ends partial is fine; a failed one, or one that reached the
   * token cap, stops the import, and going on uses the ontology's own retry.
   */
  private async connectData(
    job: PackageJob,
    ontologyId: string,
    semanticModelId: string,
    person: PersonActor,
    writes: PackageWrites,
  ): Promise<void> {
    let started = false;
    for (;;) {
      await job.prove();
      const ontology = await this.prisma.ontology.findUnique({
        where: { id: ontologyId },
        select: { status: true, semanticModelId: true, build: { select: { kind: true, status: true, steps: true } } },
      });
      if (!ontology) throw new PackageJobError('PACKAGE_ITEM_DELETED');
      if (ontology.status === 'deleting') throw new PackageJobError('ONTOLOGY_DELETING');
      if (!ontology.semanticModelId) {
        await writes.connectSemanticModel(ontologyId, semanticModelId, person);
        started = true;
        continue;
      }
      const buildSteps = (ontology.build?.steps ?? []) as { state: string; errorCode: string | null }[];
      if (buildSteps.length > 0) {
        job.advance('connect_data', buildSteps.filter((s) => s.state === 'done' || s.state === 'skipped').length, buildSteps.length);
      }
      if (isRunning(ontology)) {
        await new Promise((resolve) => setTimeout(resolve, BUILD_POLL_MS));
        continue;
      }
      const capped = buildSteps.some((s) => s.errorCode === TOKEN_BUDGET_EXCEEDED);
      const failed = ontology.status === 'failed' || ontology.build?.status === 'failed';
      if (!capped && !failed) return;
      if (started) throw new PackageJobError(capped ? TOKEN_BUDGET_EXCEEDED : 'PACKAGE_BUILD_FAILED');
      await this.ontologies.retryBuild(ontologyId, person.id);
      started = true;
    }
  }

  // ─── Shared ───────────────────────────────────────────────────────────────

  /** The person as they are now: a right lost since the request stops the job. */
  private async personFor(userId: string, hasModel: boolean, sourceMap: SourceMap): Promise<PersonActor> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true, userRoles: { select: { role: { select: { name: true, rolePermissions: { select: { permission: { select: { name: true } } } } } } } } },
    });
    const roles = user?.userRoles.map((ur) => ur.role) ?? [];
    const held = new Set(roles.flatMap((role) => role.rolePermissions.map((rp) => rp.permission.name)));
    const needed = [PERMISSIONS.ONTOLOGIES_WRITE, ...(hasModel ? [PERMISSIONS.SEMANTIC_MODELS_WRITE, PERMISSIONS.CONNECTIONS_READ] : [])];
    if (!user?.isActive || needed.some((permission) => !held.has(permission))) throw new PackageJobError('PACKAGE_PERMISSION_LOST');
    const person: PersonActor = { id: userId, roles: roles.map((role) => role.name) };
    for (const { connectionId } of Object.values(hasModel ? (sourceMap ?? {}) : {})) {
      if ((await this.access.levelOf(person, 'connection', connectionId)) === null) throw new PackageJobError('PACKAGE_CONNECTION_ACCESS_LOST');
    }
    return person;
  }

  /** The stored file, read again each time. */
  private async contentOf(job: PackageJob): Promise<PackageContent> {
    const row = await this.prisma.ontologyPackageImport.findUnique({ where: { id: job.packageId }, select: { file: true } });
    if (!row?.file) throw new PackageJobError('PACKAGE_FILE_GONE');
    return this.reader.read(Buffer.from(row.file), job.signal, job.userId);
  }

  private async stateOf(job: PackageJob) {
    return this.prisma.ontologyPackageImport.findUniqueOrThrow({
      where: { id: job.packageId },
      select: {
        semanticModelId: true,
        ontologyId: true,
        ontologyName: true,
        modelName: true,
        sourceMap: true,
        fileName: true,
        report: true,
        cancelRequestedAt: true,
      },
    });
  }

  private async own(packageId: string, userId: string) {
    const row = await this.prisma.ontologyPackageImport.findFirst({ where: { id: packageId, userId }, select: VIEW_SELECT });
    if (!row) throw this.notFound();
    return row;
  }

  private notFound() {
    return new NotFoundException({ code: 'PACKAGE_NOT_FOUND', message: 'Package not found' });
  }

  private async assertFile(packageId: string): Promise<void> {
    if ((await this.prisma.ontologyPackageImport.count({ where: { id: packageId, file: { not: null } } })) === 0) throw fileGone();
  }

  /** Among the ontologies the person reaches: the answer says nothing of others. */
  private async assertOntologyNameFree(name: string, person: PersonActor): Promise<void> {
    const key = (value: string) => value.trim().toLowerCase();
    const taken = await this.prisma.ontology.findMany({
      where: { AND: [this.access.where(person, 'ontology'), { status: { not: 'deleting' } }] },
      select: { name: true },
    });
    if (taken.some((ontology) => key(ontology.name) === key(name))) {
      throw conflict('ONTOLOGY_NAME_TAKEN', 'An ontology already has this name; choose another one');
    }
  }
}

type PackageState = Awaited<ReturnType<OntologyPackageImportService['stateOf']>>;

/** A source that could not be listed says so, and has to be checked again before an import. */
const BLOCKING: readonly string[] = ['listing_failed', 'connection_access_required'];

function sourceResults(result: NewModelResult): PackageSourceResult[] {
  const sourceOf = new Map(result.sourceMapping.map((m) => [m.dataset, m.sourceKey]));
  const { sources } = result;
  return result.modelSources.map((source) => {
    const own = result.sourceMapping.filter((m) => m.sourceKey === source.key).map((m) => m.dataset);
    const here = <T extends { dataset: string }>(entries: T[]) => entries.filter((e) => sourceOf.get(e.dataset) === source.key);
    const missing = here<SourceCheck['missing'][number]>(sources.missing);
    const unchecked = here<SourceCheck['unchecked'][number]>(sources.unchecked);
    const code = unchecked.find((u) => BLOCKING.includes(u.reason))?.reason ?? null;
    const lost = new Set([...missing, ...unchecked].map((e) => e.dataset));
    return {
      sourceKey: source.key,
      connectionId: source.connectionId,
      connectionName: source.connectionName,
      status: code ? 'could_not_be_checked' : 'checked',
      code,
      tables: own.length,
      found: own.filter((dataset) => !lost.has(dataset)).length,
      missing: missing.map((m) => ({ dataset: m.dataset, source: m.source })),
      unchecked: unchecked.map((u) => ({ dataset: u.dataset, reason: u.reason })),
    };
  });
}
