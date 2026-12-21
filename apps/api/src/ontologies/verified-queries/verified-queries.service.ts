import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { EmbeddingService } from '../../embedding/embedding.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { isReadOnlyViolation, validateReadOnly } from '../../connections/drivers/read-only-sql';
import { cosineSimilarity, sqlDialectForDatabaseType } from './verified-query-match';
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

/** Longest validation error kept on a row and returned to the client. */
const MAX_ERROR_LENGTH = 1000;

/** Columns returned to clients: never the embedding. */
const PUBLIC_SELECT = {
  id: true,
  ontologyId: true,
  question: true,
  sql: true,
  notes: true,
  sourceMessageId: true,
  createdByUserId: true,
  status: true,
  lastValidatedAt: true,
  lastValidationError: true,
  createdAt: true,
  updatedAt: true,
  createdByUser: { select: { id: true, email: true, displayName: true } },
} as const;

interface OntologyConnection {
  connectionId: string;
  databaseName: string;
  dbType: string;
}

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
 * Audit meta holds ids and field names only, never the question or the SQL.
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
    await this.requireOntology(ontologyId);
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
   */
  async findSimilar(
    ontologyId: string,
    questionEmbedding: number[],
    options: {
      threshold: number;
      limit: number;
      /** Ids left out of this lookup only (BM.20 benchmark hold-out); nothing stored changes. */
      excludeIds?: string[];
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
        embedding: true,
        // Who saved it and when (DA4.4 evidence receipt); never the email
        createdAt: true,
        createdByUser: { select: { displayName: true, providerDisplayName: true } },
      },
    });
    return rows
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
        };
      })
      .filter((r) => r.score >= options.threshold)
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .slice(0, options.limit);
  }

  // ─── Writes (controller only) ─────────────────────────────────────────────

  /** Create a verified query. An active one must pass the read-only validator and the dry run. */
  async create(ontologyId: string, dto: CreateVerifiedQueryDto, userId: string) {
    const connection = await this.requireOntology(ontologyId);
    const status: VerifiedQueryStatus = dto.status ?? 'active';

    if (dto.sourceMessageId) {
      const message = await this.prisma.dataChatMessage.findFirst({
        where: { id: dto.sourceMessageId, role: 'assistant', chat: { ontologyId } },
        select: { id: true },
      });
      if (!message) {
        throw new BadRequestException('The source message is not an answer in a chat on this ontology');
      }
    }

    const validation = await this.runValidation(connection, dto.sql);
    if (status === 'active' && !validation.ok) throw this.invalidQueryError(validation);

    const embedding = await this.embed(dto.question);
    const item = await this.prisma.dataAgentVerifiedQuery.create({
      data: {
        ontologyId,
        question: dto.question,
        sql: dto.sql,
        notes: dto.notes ?? null,
        embedding,
        sourceMessageId: dto.sourceMessageId ?? null,
        createdByUserId: userId,
        status,
        lastValidatedAt: new Date(),
        lastValidationError: validation.ok ? null : validation.error,
      },
      select: PUBLIC_SELECT,
    });

    await this.audit(userId, 'verified_query.created', item.id, {
      ontologyId,
      verifiedQueryId: item.id,
      status,
      sourceMessageId: dto.sourceMessageId ?? null,
    });
    this.logger.log(`Verified query ${item.id} created for ontology ${ontologyId} by user ${userId}`);
    return item;
  }

  /**
   * Update a verified query. A changed question is re-embedded; a changed SQL,
   * or a switch to active, is validated again and must pass to stay active.
   */
  async update(ontologyId: string, id: string, dto: UpdateVerifiedQueryDto, userId: string) {
    const connection = await this.requireOntology(ontologyId);
    const existing = await this.prisma.dataAgentVerifiedQuery.findFirst({ where: { id, ontologyId } });
    if (!existing) throw new NotFoundException(`Verified query with ID ${id} not found`);

    const data: Record<string, unknown> = {};
    const changed: string[] = [];
    if (dto.question !== undefined && dto.question !== existing.question) {
      data.question = dto.question;
      data.embedding = await this.embed(dto.question);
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

    if (changed.includes('sql') || (changed.includes('status') && status === 'active')) {
      const validation = await this.runValidation(connection, sql);
      if (status === 'active' && !validation.ok) throw this.invalidQueryError(validation);
      data.lastValidatedAt = new Date();
      data.lastValidationError = validation.ok ? null : validation.error;
    }

    if (changed.length === 0) return this.getById(ontologyId, id);

    const item = await this.prisma.dataAgentVerifiedQuery.update({
      where: { id },
      data,
      select: PUBLIC_SELECT,
    });
    await this.audit(userId, 'verified_query.updated', id, {
      ontologyId,
      verifiedQueryId: id,
      fields: changed,
      status,
    });
    return item;
  }

  async delete(ontologyId: string, id: string, userId: string): Promise<void> {
    const existing = await this.prisma.dataAgentVerifiedQuery.findFirst({
      where: { id, ontologyId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException(`Verified query with ID ${id} not found`);
    await this.prisma.dataAgentVerifiedQuery.delete({ where: { id } });
    await this.audit(userId, 'verified_query.deleted', id, { ontologyId, verifiedQueryId: id });
  }

  /**
   * Dry-run a verified query now and store the result. A failing active query
   * is disabled: a query that fails cannot stay active.
   */
  async validate(ontologyId: string, id: string, userId: string) {
    const connection = await this.requireOntology(ontologyId);
    const existing = await this.prisma.dataAgentVerifiedQuery.findFirst({ where: { id, ontologyId } });
    if (!existing) throw new NotFoundException(`Verified query with ID ${id} not found`);

    const validation = await this.runValidation(connection, existing.sql);
    const disable = !validation.ok && existing.status === 'active';
    const item = await this.prisma.dataAgentVerifiedQuery.update({
      where: { id },
      data: {
        lastValidatedAt: new Date(),
        lastValidationError: validation.ok ? null : validation.error,
        ...(disable ? { status: 'disabled' } : {}),
      },
      select: PUBLIC_SELECT,
    });
    await this.audit(userId, 'verified_query.updated', id, {
      ontologyId,
      verifiedQueryId: id,
      fields: disable ? ['validation', 'status'] : ['validation'],
      validationOk: validation.ok,
      status: item.status,
    });
    return { validation, item };
  }

  /**
   * Re-validate every active verified query of an ontology after a rebuild.
   * Failing ones are disabled with their error and returned, so the owner
   * sees them. Never throws: a failure here must not fail the rebuild.
   */
  async revalidateForOntology(ontologyId: string, userId: string): Promise<VerifiedQueryRevalidation> {
    const result: VerifiedQueryRevalidation = { checked: 0, disabled: [] };
    try {
      const rows = await this.prisma.dataAgentVerifiedQuery.findMany({
        where: { ontologyId, status: 'active' },
        select: { id: true, question: true, sql: true },
      });
      if (rows.length === 0) return result;
      const connection = await this.requireOntology(ontologyId);

      for (const row of rows) {
        const validation = await this.runValidation(connection, row.sql);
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
        `Re-validating verified queries of ontology ${ontologyId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return result;
  }

  // ─── Validation ───────────────────────────────────────────────────────────

  /**
   * The read-only validator (DA2.3), then a warehouse dry run: the driver's
   * `EXPLAIN` (or the engine's equivalent) through
   * `DiscoveryService.validateQuery` (DA2.11). A driver that cannot dry-run
   * reports `skipped`.
   */
  async runValidation(connection: OntologyConnection, sql: string): Promise<VerifiedQueryValidation> {
    try {
      validateReadOnly(sql, { dialect: sqlDialectForDatabaseType(connection.dbType) });
    } catch (error) {
      if (isReadOnlyViolation(error)) return { ok: false, stage: 'read_only', error: error.message };
      return { ok: false, stage: 'read_only', error: clip(errorText(error)) };
    }

    try {
      const { data } = await this.discoveryService.validateQuery(connection.connectionId, sql, connection.databaseName);
      if (data.ok) return { ok: true, stage: 'dry_run', method: 'explain', ...(data.skipped ? { skipped: true } : {}) };
      return { ok: false, stage: 'dry_run', error: clip(data.error) };
    } catch (error) {
      if (isReadOnlyViolation(error)) return { ok: false, stage: 'read_only', error: error.message };
      return { ok: false, stage: 'dry_run', error: clip(errorText(error)) };
    }
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private async requireOntology(ontologyId: string): Promise<OntologyConnection> {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: {
        id: true,
        semanticModel: {
          select: { connectionId: true, databaseName: true, connection: { select: { dbType: true } } },
        },
      },
    });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    const sm = ontology.semanticModel;
    return {
      connectionId: sm?.connectionId ?? '',
      databaseName: sm?.databaseName ?? '',
      dbType: String(sm?.connection?.dbType ?? ''),
    };
  }

  private async embed(question: string): Promise<number[]> {
    try {
      return await this.embeddingService.getProvider().generateEmbedding(question);
    } catch (error) {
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

function clip(text: string): string {
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text;
}
