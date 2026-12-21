import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { proveRelationship, type ProofRunner } from '../agent/relationships/prove-relationship';
import { ElementKind, ElementProposal, extractElements, summarizeFragment, definitionOf } from './element-document';
import { documentDatasets, fragmentAfterProof, proposalFromFragment, rowAfterProof } from './relationship-recheck';

type Obj = Record<string, any>;

/**
 * SMQ.13 (#321): "Run the proof again" for one relationship.
 *
 * Runs the SMQ.7 proof (`proveRelationship`) on the relationship as it is
 * stored now (in the document, or the fragment of a rejected proposal),
 * through `DiscoveryService.runRelationshipProof`: SQL built in code from
 * table and column names, `validateReadOnly`, the driver's read-only path.
 *
 * It records the outcome and changes nothing else: the check status, reason
 * code and evidence of the row; the cardinality and check status in the
 * relationship's Knecta extension. It never moves a relationship in or out
 * of the model and never changes a review decision. A statement that cannot
 * run makes the outcome `inconclusive`, never `passed`. Logs and audit hold
 * ids, the key, the outcome, the reason code, counts and timings: never a
 * value or SQL.
 */
@Injectable()
export class RelationshipRecheckService {
  private readonly logger = new Logger(RelationshipRecheckService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
  ) {}

  /** Seam for tests: the proof runner (the discovery service). */
  protected runner(): ProofRunner {
    return this.discovery;
  }

  async recheck(semanticModelId: string, elementId: string, expectedVersion: number | undefined, userId: string) {
    if (expectedVersion === undefined) {
      throw new HttpException(
        { code: 'PRECONDITION_REQUIRED', message: 'If-Match with the model version is required' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { id: true, model: true, modelVersion: true, connectionId: true, databaseName: true },
    });
    if (!model) throw new NotFoundException(`Semantic model with ID ${semanticModelId} not found`);
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id: elementId, semanticModelId } });
    if (!row) throw new NotFoundException(`Element ${elementId} not found in semantic model ${semanticModelId}`);
    if (row.kind !== 'relationship') {
      throw new BadRequestException({ code: 'NOT_A_RELATIONSHIP', message: 'Only a relationship has a proof to run again' });
    }
    if (model.modelVersion !== expectedVersion) this.stale(model.modelVersion);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });

    const proposal = row.proposal as unknown as ElementProposal | null;
    const inDoc = extractElements(model.model).find((e) => e.kind === 'relationship' && e.key === row.key);
    const fragment: Obj | null = row.inModel ? (inDoc?.fragment ?? null) : (proposal?.fragment ?? null);
    if (!fragment) {
      throw new ConflictException({ code: 'ELEMENT_NOT_FOUND_IN_MODEL', message: 'The relationship is not in the model document' });
    }

    const datasets = documentDatasets(model.model);
    const proposed = proposalFromFragment(row.key, row.origin, fragment, datasets);
    const proof = await proveRelationship(proposed, { connectionId: model.connectionId, database: model.databaseName, datasets, profiles: [] }, this.runner());
    const now = new Date();
    const update = rowAfterProof(proof, now);
    const nextFragment = fragmentAfterProof(fragment, proof);

    // The Knecta extension of the relationship follows the proof: in the document, or in the stored proposal
    let nextDocument: Obj | null = null;
    let nextProposal: ElementProposal | null = null;
    if (nextFragment) {
      if (row.inModel) {
        nextDocument = JSON.parse(JSON.stringify(model.model)) as Obj;
        const list: Obj[] = definitionOf(nextDocument)?.relationships ?? [];
        const index = list.findIndex((r) => r && r.name === row.key);
        if (index >= 0) list[index] = nextFragment;
        else nextDocument = null;
      } else if (proposal) {
        nextProposal = { ...proposal, fragment: nextFragment };
      }
    }

    const newVersion = await this.prisma.$transaction(async (tx) => {
      const bumped = await tx.semanticModel.updateMany({
        where: { id: semanticModelId, modelVersion: expectedVersion },
        data: { modelVersion: { increment: 1 }, ...(nextDocument ? { model: nextDocument as Prisma.InputJsonValue } : {}) },
      });
      if (bumped.count === 0) this.stale();
      await tx.semanticModelElement.update({
        where: { id: row.id },
        data: {
          checkStatus: update.checkStatus,
          reasonCode: update.reasonCode,
          evidence: update.evidence as Prisma.InputJsonValue,
          ...(nextProposal ? { proposal: nextProposal as unknown as Prisma.InputJsonValue } : {}),
        },
      });
      return expectedVersion + 1;
    });

    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'semantic_model.relationship_rechecked',
        targetType: 'semantic_model',
        targetId: semanticModelId,
        meta: {
          semanticModelId,
          elementId: row.id,
          key: row.key,
          checkStatus: proof.checkStatus,
          reasonCode: proof.reasonCode ?? null,
          warehouseQueries: proof.evidence.warehouseQueries,
          ms: proof.evidence.ms,
          documentChanged: nextDocument !== null,
          modelVersion: newVersion,
        } as Prisma.InputJsonValue,
      },
    });
    this.logger.log(
      `Model ${semanticModelId}: relationship ${row.key} rechecked: ${proof.checkStatus}${proof.reasonCode ? ` ${proof.reasonCode}` : ''} ` +
        `(${proof.evidence.warehouseQueries} statements, ${proof.evidence.ms} ms, version ${newVersion})`,
    );

    const stored = await this.prisma.semanticModelElement.findUnique({ where: { id: row.id } });
    const frag = nextFragment ?? fragment;
    return {
      modelVersion: newVersion,
      element: {
        id: stored!.id,
        kind: stored!.kind,
        key: stored!.key,
        name: typeof frag.name === 'string' ? frag.name : stored!.key,
        dataset: null,
        summary: summarizeFragment(stored!.kind as ElementKind, frag),
        origin: stored!.origin,
        reviewStatus: stored!.reviewStatus,
        checkStatus: stored!.checkStatus,
        reasonCode: stored!.reasonCode,
        evidence: stored!.evidence,
        inModel: stored!.inModel,
        editedByUser: stored!.editedByUser,
        decidedByUserId: stored!.decidedByUserId,
        decidedAt: stored!.decidedAt,
        runId: stored!.runId,
        updatedAt: stored!.updatedAt,
      },
    };
  }

  private stale(current?: number): never {
    throw new ConflictException({
      code: 'MODEL_VERSION_STALE',
      message: 'The semantic model changed since you loaded it; reload and try again',
      ...(current !== undefined ? { details: { modelVersion: current } } : {}),
    });
  }
}
