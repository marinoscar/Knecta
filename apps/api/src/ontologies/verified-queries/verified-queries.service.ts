import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { itemNotFound } from '../../access/access-items';
import { withAiUsageDefault } from '../../ai-usage/ai-usage-context';
import { TokenBudgetExceededException } from '../../ai-usage/token-budget.exception';
import { PrismaService } from '../../prisma/prisma.service';
import { assertNotDeleting, lockUnlessDeleting } from '../deletion/deletion-guard';
import { noSemanticModel } from '../no-semantic-model';
import { EmbeddingService } from '../../embedding/embedding.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { cosineSimilarity, sqlDialectForDatabaseType } from './verified-query-match';
import { dryRunVerifiedQuery, type VerifiedQueryConnection } from './verified-query-dry-run';
import { connectionOfDecision, decideQuerySource, sourceKeyToStore, sourceRefusal, sourceRefusedError, type QuerySourceDecision } from './verified-query-source';
import type {
  CreateVerifiedQueryDto,
  UpdateVerifiedQueryDto,
  VerifiedQueryStatus,
} from './dto/verified-query.dto';
import type {
  DisabledVerifiedQuery,
  VerifiedExample,
  VerifiedQueryRevalidation,
  VerifiedQueryValidation,
} from './verified-query.types';
import { isReadOnlyViolation, validateReadOnly } from '../../connections/drivers/read-only-sql';
import { MODEL_SOURCES_INCLUDE, toModelSources, type ModelSource } from '../../semantic-models/sources/source-rows';
import { datasetsOnlyCheckOf, discoveryOverModel } from '../sources/load-query-datasets';
import { commitWithinBudget } from '../../common/request-budget';

/** Body code of the 409 of a save from an answer that already has an active verified query (ANS.16, #1062). */
export const ANSWER_ALREADY_VERIFIED = 'ANSWER_ALREADY_VERIFIED';

/** What the check of a statement needs of the ontology: its model and the sources it reads. */
interface QueryScope {
  model: unknown;
  sources: ModelSource[];
}

/** Columns returned to clients: never the embedding. */
const PUBLIC_SELECT = {
  id: true,
  ontologyId: true,
  question: true,
  sql: true,
  notes: true,
  sourceKey: true,
  sourceMessageId: true,
  createdByUserId: true,
  status: true,
  lastValidatedAt: true,
  lastValidationError: true,
  createdAt: true,
  updatedAt: true,
  createdByUser: { select: { id: true, email: true, displayName: true } },
} as const;

/**
 * Verified question and SQL pairs per ontology (DA2.15).
 *
 * Write methods (`create`, `update`, `delete`, `validate`) are called only by
 * `VerifiedQueriesController`, i.e. by a signed-in user with
 * `ontologies:write`; `revalidateForOntology` only by the ontology rebuild,
 * itself a user action with `ontologies:write`. No agent tool, MCP tool,
 * model output or background job creates or changes a verified query
 * (`test/architecture/verified-queries.spec.ts` checks the callers).
 *
 * Audit meta holds ids, field names and source keys only, never the question or the SQL.
 */
@Injectable()
export class VerifiedQueriesService {
  private readonly logger = new Logger(VerifiedQueriesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly embeddingService: EmbeddingService,
    private readonly discoveryService: DiscoveryService,
  ) {}

  // ─── Reads ────────────────────────────────────────────────────────────────

  async list(ontologyId: string, status?: VerifiedQueryStatus) {
    // An ontology without a semantic model has none: an empty list
    await this.loadScope(ontologyId);
    const items = await this.prisma.dataAgentVerifiedQuery.findMany({
      where: { ontologyId, ...(status ? { status } : {}) },
      orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
      select: PUBLIC_SELECT,
    });
    return { items, total: items.length };
  }

  /**
   * Question text of the ontology's active verified queries, most recently
   * validated first (never validated last), at most `limit` (DA4.22 starter
   * questions). Read only: no SQL, no embedding.
   */
  async listActiveQuestions(ontologyId: string, limit: number): Promise<Array<{ id: string; question: string }>> {
    if (limit <= 0) return [];
    return this.prisma.dataAgentVerifiedQuery.findMany({
      where: { ontologyId, status: 'active' },
      orderBy: [{ lastValidatedAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }],
      take: limit,
      select: { id: true, question: true },
    });
  }

  async getById(ontologyId: string, id: string) {
    const item = await this.prisma.dataAgentVerifiedQuery.findFirst({
      where: { id, ontologyId },
      select: PUBLIC_SELECT,
    });
    if (!item) throw new NotFoundException(`Verified query with ID ${id} not found`);
    return item;
  }

  /**
   * The ontology's active verified queries most similar to a question:
   * cosine similarity in process, at least `threshold`, best first, at most
   * `limit`. Rows embedded with another model (different length) are skipped.
   * One whose SQL reads something else than the datasets of the model (#736)
   * is left out, whatever `dataAgent.guards.datasetsOnly` says: it would teach
   * the model a table it may not read. `onLeftOut` gets how many.
   */
  async findSimilar(
    ontologyId: string,
    questionEmbedding: number[],
    options: {
      threshold: number;
      limit: number;
      /** Ids left out of this lookup only (BM.20 benchmark hold-out); nothing stored changes. */
      excludeIds?: string[];
      onLeftOut?: (count: number) => void;
    },
  ): Promise<Array<Omit<VerifiedExample, 'datasets'>>> {
    if (!questionEmbedding?.length || options.limit <= 0) return [];
    const excluded = new Set(options.excludeIds ?? []);
    const rows = await this.prisma.dataAgentVerifiedQuery.findMany({
      where: { ontologyId, status: 'active', ...(excluded.size > 0 ? { id: { notIn: [...excluded] } } : {}) },
      select: {
        id: true,
        question: true,
        sql: true,
        notes: true,
        sourceKey: true,
        embedding: true,
        // Who saved it and when (DA4.4 evidence receipt); never the email
        createdAt: true,
        createdByUser: { select: { displayName: true, providerDisplayName: true } },
      },
    });
    const similar = rows
      .filter((r) => !excluded.has(r.id))
      .map((r) => {
        const verifiedBy = r.createdByUser?.displayName ?? r.createdByUser?.providerDisplayName ?? null;
        return {
          id: r.id,
          question: r.question,
          sql: r.sql,
          notes: r.notes,
          score: Math.round(cosineSimilarity(questionEmbedding, r.embedding) * 1e4) / 1e4,
          ...(r.createdByUser !== undefined ? { verifiedBy } : {}),
          ...(r.createdAt ? { verifiedAt: new Date(r.createdAt).toISOString() } : {}),
          ...(r.sourceKey ? { sourceKey: r.sourceKey } : {}),
        };
      })
      .filter((r) => r.score >= options.threshold)
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    if (similar.length === 0) return [];
    const { model, sources } = await this.requireOntology(ontologyId);
    const readsDatasetsOnly = datasetsOnlyCheckOf(model, sources);
    const found: typeof similar = [];
    let leftOut = 0;
    for (const example of similar) {
      if (found.length === options.limit) break;
      const decision = decideQuerySource(model, sources, example.sql, example.sourceKey);
      // One with no connection of its own is left out by the grounding service, which says so
      if (decision.status !== 'source' || readsDatasetsOnly(example.sql, connectionOfDecision(decision))) found.push(example);
      else leftOut += 1;
    }
    if (leftOut > 0) options.onLeftOut?.(leftOut);
    return found;
  }

  // ─── Writes (controller only) ─────────────────────────────────────────────

  /** Create a verified query. An active one must pass the read-only validator and the dry run. */
  async create(ontologyId: string, dto: CreateVerifiedQueryDto, userId: string) {
    const scope = await this.requireWritableOntology(ontologyId);
    const status: VerifiedQueryStatus = dto.status ?? 'active';

    if (dto.sourceMessageId) {
      const message = await this.prisma.dataChatMessage.findFirst({
        where: { id: dto.sourceMessageId, role: 'assistant', chat: { ontologyId } },
        select: { id: true },
      });
      if (!message) {
        throw new BadRequestException('The source message is not an answer in a chat on this ontology');
      }
      // Before the dry run and the embedding: a second save costs nothing
      await this.assertNotAlreadyVerified(this.prisma, ontologyId, dto.sourceMessageId);
    }

    const validation = await this.checkSql(scope, dto.sql, dto.sourceKey);
    if (status === 'active' && !validation.ok) throw this.invalidQueryError(validation);

    const sourceKey = sourceKeyToStore(scope.model, scope.sources, dto.sql, dto.sourceKey);
    const embedding = await this.embed(ontologyId, dto.question, userId);
    const item = await this.write(ontologyId, async (tx) => {
      if (dto.sourceMessageId) await this.lockSourceAnswer(tx, ontologyId, dto.sourceMessageId);
      return tx.dataAgentVerifiedQuery.create({
        data: {
          ontologyId,
          question: dto.question,
          sql: dto.sql,
          notes: dto.notes ?? null,
          sourceKey,
          embedding,
          sourceMessageId: dto.sourceMessageId ?? null,
          createdByUserId: userId,
          status,
          lastValidatedAt: new Date(),
          lastValidationError: validation.ok ? null : validation.error,
        },
        select: PUBLIC_SELECT,
      });
    });

    await this.audit(userId, 'verified_query.created', item.id, {
      ontologyId,
      verifiedQueryId: item.id,
      status,
      sourceMessageId: dto.sourceMessageId ?? null,
      ...(sourceKey ? { sourceKey } : {}),
    });
    this.logger.log(`Verified query ${item.id} created for ontology ${ontologyId} by user ${userId}`);
    return item;
  }

  /**
   * Update a verified query. A changed question is re-embedded; a changed SQL,
   * a switch to active or another source key is validated again and must pass
   * to stay active. A stored source key was given for the stored SQL: it does
   * not speak for a changed one.
   */
  async update(ontologyId: string, id: string, dto: UpdateVerifiedQueryDto, userId: string) {
    const scope = await this.requireWritableOntology(ontologyId);
    const existing = await this.prisma.dataAgentVerifiedQuery.findFirst({ where: { id, ontologyId } });
    if (!existing) throw new NotFoundException(`Verified query with ID ${id} not found`);

    const data: Record<string, unknown> = {};
    const changed: string[] = [];
    if (dto.question !== undefined && dto.question !== existing.question) {
      data.question = dto.question;
      data.embedding = await this.embed(ontologyId, dto.question, userId);
      changed.push('question');
    }
    if (dto.notes !== undefined && (dto.notes ?? null) !== existing.notes) {
      data.notes = dto.notes ?? null;
      changed.push('notes');
    }
    const sql = dto.sql ?? existing.sql;
    if (dto.sql !== undefined && dto.sql !== existing.sql) {
      data.sql = dto.sql;
      changed.push('sql');
    }
    const status = (dto.status ?? existing.status) as VerifiedQueryStatus;
    if (status !== existing.status) {
      data.status = status;
      changed.push('status');
    }
    // Enabling one must not give its answer a second active verified query
    const enabledSource = changed.includes('status') && status === 'active' ? existing.sourceMessageId : null;
    if (enabledSource) await this.assertNotAlreadyVerified(this.prisma, ontologyId, enabledSource, id);

    const isSqlChanged = changed.includes('sql');
    const isOtherSource = dto.sourceKey !== undefined && dto.sourceKey !== existing.sourceKey;
    if (isSqlChanged || isOtherSource || (changed.includes('status') && status === 'active')) {
      const given = dto.sourceKey !== undefined || isSqlChanged ? dto.sourceKey : existing.sourceKey;
      const validation = await this.checkSql(scope, sql, given);
      const sourceKey = sourceKeyToStore(scope.model, scope.sources, sql, given);
      if (sourceKey !== existing.sourceKey) {
        data.sourceKey = sourceKey;
        changed.push('sourceKey');
      }
      if (status === 'active' && !validation.ok) throw this.invalidQueryError(validation);
      data.lastValidatedAt = new Date();
      data.lastValidationError = validation.ok ? null : validation.error;
    }

    if (changed.length === 0) return this.getById(ontologyId, id);

    const item = await this.write(ontologyId, async (tx) => {
      if (enabledSource) await this.lockSourceAnswer(tx, ontologyId, enabledSource, id);
      return tx.dataAgentVerifiedQuery.update({ where: { id }, data, select: PUBLIC_SELECT });
    });
    await this.audit(userId, 'verified_query.updated', id, {
      ontologyId,
      verifiedQueryId: id,
      fields: changed,
      status,
      ...(changed.includes('sourceKey') ? { sourceKey: item.sourceKey } : {}),
    });
    return item;
  }

  async delete(ontologyId: string, id: string, userId: string): Promise<void> {
    const existing = await this.prisma.dataAgentVerifiedQuery.findFirst({
      where: { id, ontologyId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException(`Verified query with ID ${id} not found`);
    await this.write(ontologyId, (tx) => tx.dataAgentVerifiedQuery.delete({ where: { id } }));
    await this.audit(userId, 'verified_query.deleted', id, { ontologyId, verifiedQueryId: id });
  }

  /**
   * Dry-run a verified query now and store the result. A failing active query
   * is disabled: a query that fails cannot stay active. SQL across connections
   * is stored as a failure too, then answered with 422, and so is a stored
   * source key that is no longer valid. When it cannot be told which connection
   * it reads, or the request names a wrong one, nothing is stored. The result
   * is that of the source it ran on, so a source key of the request is kept
   * with it when it was needed.
   */
  async validate(ontologyId: string, id: string, userId: string, sourceKey?: string) {
    const scope = await this.requireWritableOntology(ontologyId);
    const existing = await this.prisma.dataAgentVerifiedQuery.findFirst({ where: { id, ontologyId } });
    if (!existing) throw new NotFoundException(`Verified query with ID ${id} not found`);

    const decision = decideQuerySource(scope.model, scope.sources, existing.sql, sourceKey ?? existing.sourceKey);
    const refused = decision.status === 'source' ? null : sourceRefusedError(decision);
    const isFaultOfQuery = decision.status === 'cross_source' || (decision.status === 'invalid_source' && !sourceKey);
    if (refused && !isFaultOfQuery) throw refused;
    const kept = sourceKey && !refused ? sourceKeyToStore(scope.model, scope.sources, existing.sql, sourceKey) : existing.sourceKey;
    const isOtherSource = kept !== existing.sourceKey;
    const validation = await this.validationOf(decision, existing.sql, scope);
    const disable = !validation.ok && existing.status === 'active';
    const item = await this.write(ontologyId, (tx) => tx.dataAgentVerifiedQuery.update({
      where: { id },
      data: {
        lastValidatedAt: new Date(),
        lastValidationError: validation.ok ? null : validation.error,
        ...(disable ? { status: 'disabled' } : {}),
        ...(isOtherSource ? { sourceKey: kept } : {}),
      },
      select: PUBLIC_SELECT,
    }));
    await this.audit(userId, 'verified_query.updated', id, {
      ontologyId,
      verifiedQueryId: id,
      fields: ['validation', ...(disable ? ['status'] : []), ...(isOtherSource ? ['sourceKey'] : [])],
      validationOk: validation.ok,
      status: item.status,
      ...(isOtherSource ? { sourceKey: kept } : {}),
      ...(validation.ok === false && validation.stage === 'source' ? { reason: validation.code } : {}),
    });
    if (refused) throw refused;
    return { validation, item };
  }

  /**
   * Re-validate every active verified query of an ontology after a rebuild.
   * Failing ones are disabled with their error and returned, so the owner
   * sees them. One whose connection cannot be told stays active and is
   * returned in `notChecked`. Never throws: a failure here must not fail the
   * rebuild. `stillWanted` is asked before each write; false ends the work (#772).
   */
  async revalidateForOntology(
    ontologyId: string,
    userId: string,
    stillWanted?: () => Promise<boolean>,
  ): Promise<VerifiedQueryRevalidation> {
    const result: VerifiedQueryRevalidation = { checked: 0, disabled: [] };
    try {
      const rows = await this.prisma.dataAgentVerifiedQuery.findMany({
        where: { ontologyId, status: 'active' },
        select: { id: true, question: true, sql: true, sourceKey: true },
      });
      if (rows.length === 0) return result;
      const scope = await this.requireOntology(ontologyId);

      for (const row of rows) {
        const decision = decideQuerySource(scope.model, scope.sources, row.sql, row.sourceKey);
        if (decision.status === 'ambiguous') {
          (result.notChecked ??= []).push({ id: row.id, question: row.question, reason: 'source_ambiguous' });
          continue;
        }
        const validation = await this.validationOf(decision, row.sql, scope);
        if (stillWanted && !(await stillWanted())) return result;
        result.checked++;
        await this.prisma.dataAgentVerifiedQuery.update({
          where: { id: row.id },
          data: {
            lastValidatedAt: new Date(),
            lastValidationError: validation.ok ? null : validation.error,
            ...(validation.ok ? {} : { status: 'disabled' }),
          },
        });
        if (!validation.ok) {
          const disabled: DisabledVerifiedQuery = { id: row.id, question: row.question, error: validation.error };
          result.disabled.push(disabled);
          await this.audit(userId, 'verified_query.updated', row.id, {
            ontologyId,
            verifiedQueryId: row.id,
            fields: ['validation', 'status'],
            validationOk: false,
            status: 'disabled',
            reason: 'ontology_rebuild',
          });
        }
      }
      this.logger.log(
        `Re-validated ${result.checked} verified queries of ontology ${ontologyId}: ${result.disabled.length} disabled`,
      );
    } catch (error) {
      this.logger.warn(
        `Re-validating verified queries of ontology ${ontologyId} failed (${error instanceof Error ? error.name : 'unknown error'})`,
      );
    }
    return result;
  }

  // ─── Validation ───────────────────────────────────────────────────────────

  /**
   * The SQL of a request, on the connection its tables are in. 422 when it
   * reads several connections of the model, or when that cannot be told.
   */
  private async checkSql(scope: QueryScope, sql: string, sourceKey?: string | null): Promise<VerifiedQueryValidation> {
    const decision = decideQuerySource(scope.model, scope.sources, sql, sourceKey);
    if (decision.status === 'source') return this.runValidation(connectionOfDecision(decision), sql, scope);
    // Something else than a query names no table to decide by: say what is wrong with it
    const notReadOnly = this.readOnlyProblem(scope.sources, sql);
    if (notReadOnly !== null) return { ok: false, stage: 'read_only', error: notReadOnly };
    throw sourceRefusedError(decision);
  }

  private async validationOf(decision: QuerySourceDecision, sql: string, scope: QueryScope): Promise<VerifiedQueryValidation> {
    if (decision.status === 'source') return this.runValidation(connectionOfDecision(decision), sql, scope);
    const { code, message } = sourceRefusal(decision);
    return { ok: false, stage: 'source', code, error: message };
  }

  /** Why no source of the model takes the SQL as read-only; null when one does. */
  private readOnlyProblem(sources: readonly ModelSource[], sql: string): string | null {
    let problem: string | null = null;
    for (const dialect of new Set(sources.map((s) => sqlDialectForDatabaseType(s.dbType)))) {
      try {
        validateReadOnly(sql, { dialect });
        return null;
      } catch (error) {
        problem ??= isReadOnlyViolation(error) ? error.message : 'The SQL could not be read';
      }
    }
    return problem;
  }

  /**
   * The dry run of `dryRunVerifiedQuery`, without its classification: here any failure counts.
   * With the model (`scope`), SQL that names a query dataset is dry-run with the checked query
   * of the dataset in front (#674); a dataset whose query is refused fails the validation.
   */
  async runValidation(connection: VerifiedQueryConnection, sql: string, scope?: QueryScope): Promise<VerifiedQueryValidation> {
    const discovery = scope ? discoveryOverModel(this.discoveryService, scope.model, scope.sources) : this.discoveryService;
    return (await dryRunVerifiedQuery(discovery, connection, sql)).validation;
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** A write of one row, refused with 409 `ONTOLOGY_DELETING` when the deletion began while the SQL was being checked, and not started once the budget of the request has ended (#828). */
  private write<T>(ontologyId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return commitWithinBudget(() =>
      this.prisma.$transaction(async (tx) => {
        await lockUnlessDeleting(tx, ontologyId);
        return work(tx);
      }),
    );
  }

  /**
   * 409 `ANSWER_ALREADY_VERIFIED` while an active verified query of the
   * ontology was saved from this answer (ANS.16, #1062); `exceptId` is the one
   * being enabled. A disabled one does not count: its answer is to verify again.
   */
  private async assertNotAlreadyVerified(
    client: Pick<Prisma.TransactionClient, 'dataAgentVerifiedQuery'>,
    ontologyId: string,
    sourceMessageId: string,
    exceptId?: string,
  ): Promise<void> {
    const active = await client.dataAgentVerifiedQuery.findFirst({
      where: { ontologyId, sourceMessageId, status: 'active', ...(exceptId ? { id: { not: exceptId } } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
    if (!active) return;
    throw new ConflictException({
      code: ANSWER_ALREADY_VERIFIED,
      message: 'A verified query was already saved from this answer',
      details: { verifiedQueryId: active.id },
    });
  }

  /**
   * The same check inside the write, after a lock on the answer that lasts
   * until the commit: of two saves from one answer at the same moment, the
   * second waits, then finds the first.
   */
  private async lockSourceAnswer(tx: Prisma.TransactionClient, ontologyId: string, sourceMessageId: string, exceptId?: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`verified_query_source:${sourceMessageId}`}::text, 0))`;
    await this.assertNotAlreadyVerified(tx, ontologyId, sourceMessageId, exceptId);
  }

  /** `requireOntology` for a write: also 409 `ONTOLOGY_DELETING`, before any SQL runs. */
  private async requireWritableOntology(ontologyId: string): Promise<QueryScope> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { status: true } });
    if (ontology) assertNotDeleting(ontology);
    return this.requireOntology(ontologyId);
  }

  /** What SQL on the ontology runs against: 409 `ONTOLOGY_NO_SEMANTIC_MODEL` when it has no semantic model. */
  private async requireOntology(ontologyId: string): Promise<QueryScope> {
    const scope = await this.loadScope(ontologyId);
    if (!scope) throw noSemanticModel();
    return scope;
  }

  /** Null without a semantic model; 409 `MODEL_SOURCE_MISSING` when the model has no connection to run SQL on. */
  private async loadScope(ontologyId: string): Promise<QueryScope | null> {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: {
        id: true,
        semanticModel: { select: { model: true, sources: MODEL_SOURCES_INCLUDE } },
      },
    });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
    if (!ontology.semanticModel) return null;
    const sources = toModelSources(ontology.semanticModel.sources);
    if (sources.length === 0) {
      throw new ConflictException({ code: 'MODEL_SOURCE_MISSING', message: 'The semantic model has no connection to read from' });
    }
    return { model: ontology.semanticModel.model, sources };
  }

  private async embed(ontologyId: string, question: string, userId: string): Promise<number[]> {
    try {
      return await withAiUsageDefault({ userId, feature: 'verified_queries', sourceType: 'ontology', sourceId: ontologyId }, () =>
        this.embeddingService.getProvider().generateEmbedding(question),
      );
    } catch (error) {
      // Only in a job that checks each call: a save by itself is never refused
      if (error instanceof TokenBudgetExceededException) throw error;
      this.logger.warn(`Embedding a verified question failed: ${errorText(error)}`);
      throw new BadGatewayException('Could not embed the question; check the embedding provider and try again');
    }
  }

  private invalidQueryError(validation: Extract<VerifiedQueryValidation, { ok: false }>) {
    const what =
      validation.stage === 'read_only'
        ? 'The SQL is not a single read-only statement'
        : 'The SQL failed the warehouse dry run';
    return new BadRequestException({
      message: `${what}; it cannot be saved as an active verified query`,
      details: { stage: validation.stage, error: validation.error },
    });
  }

  private async audit(actorUserId: string, action: string, targetId: string, meta: Record<string, unknown>) {
    await this.prisma.auditEvent.create({
      data: { actorUserId, action, targetType: 'verified_query', targetId, meta: meta as any },
    });
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
