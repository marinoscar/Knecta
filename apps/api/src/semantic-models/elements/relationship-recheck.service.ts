import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { withModelHistory } from '../../change-history/model-history';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import type { CrossSourceProofRunner } from '../agent/relationships/cross-source/prove-across-sources';
import { proveBetween } from '../agent/relationships/cross-source/prove-between';
import { ModelConnections } from '../access/model-connections';
import { announceModelChange } from '../semantic-model-events';
import { runBulkTransaction } from './element-batch';
import { ElementProposal, extractElements, definitionOf } from './element-document';
import { recheckedElement } from './recheck-response';
import { documentDatasets, fragmentAfterProof, proposalFromFragment, rowAfterProof } from './relationship-recheck';
import { MODEL_SOURCES_INCLUDE, toModelSources } from '../sources/source-rows';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';

type Obj = Record<string, any>;

/**
 * SMQ.13 (#321): "Run the proof again" for one relationship.
 *
 * Runs the SMQ.7 proof (`proveRelationship`) on the relationship as it is
 * stored now (in the document, or the fragment of a rejected proposal),
 * through `DiscoveryService.runRelationshipProof`: SQL built in code from
 * table and column names, `validateReadOnly`, the driver's read-only path.
 * Each dataset is read on its own connection; between two, the proof compares
 * sampled keys in DuckDB (#645), also while `semanticModel.crossSource` is off.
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
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly systemSettings: SystemSettingsService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  /** Seam for tests: the proof runner (the discovery service). */
  protected runner(): CrossSourceProofRunner {
    return this.discovery;
  }

  async recheck(semanticModelId: string, elementId: string, expectedVersion: number | undefined, person: PersonActor) {
    const { id: userId } = person;
    if (expectedVersion === undefined) {
      throw new HttpException(
        { code: 'PRECONDITION_REQUIRED', message: 'If-Match with the model version is required' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { id: true, status: true, model: true, modelVersion: true, sources: MODEL_SOURCES_INCLUDE },
    });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    assertModelNotDeleting(model);
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id: elementId, semanticModelId } });
    if (!row) throw new NotFoundException(`Element ${elementId} not found in semantic model ${semanticModelId}`);
    if (row.kind !== 'relationship') {
      throw new BadRequestException({ code: 'NOT_A_RELATIONSHIP', message: 'Only a relationship or a metric can be checked again' });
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
    const sources = toModelSources(model.sources);
    if (sources.length === 0) {
      throw new ConflictException({ code: 'MODEL_SOURCE_MISSING', message: 'The semantic model has no connection to read from' });
    }
    await this.connections.assertMayReadElement(person, sources, model.model, { kind: 'relationship', key: row.key, fragment });
    const { crossSource } = resolveSemanticModelSettings((await this.systemSettings.getSettings())?.semanticModel);
    const proof = await proveBetween(proposed, sources, { datasets, profiles: [], sampleKeys: crossSource.sampleKeys }, this.runner());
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

    // Not once the budget of the request has ended: the 504 said that nothing was changed (#828)
    const newVersion = await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, semanticModelId, { action: 'relationship_checked', actorUserId: userId, guard: this.connections.guard(person) }, async () => {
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
    }));
    announceModelChange(this.events, semanticModelId, userId);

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
      element: recheckedElement(stored!, frag),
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
