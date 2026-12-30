import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { withModelHistory } from '../../change-history/model-history';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings, resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { checkMetric } from '../agent/metrics/metric-checks';
import { ModelConnections } from '../access/model-connections';
import { announceModelChange } from '../semantic-model-events';
import { runBulkTransaction } from './element-batch';
import { ElementProposal, extractElements, replaceElementFragment, splitChildKey } from './element-document';
import { metricSource } from './metric-source';
import { fragmentAfterMetricCheck, metricProposalFromFragment, otherFormulas, rowAfterMetricCheck } from './metric-recheck';
import { recheckedElement } from './recheck-response';
import { requireModelVersion, throwStaleModelVersion } from './semantic-model-elements.service';
import { MODEL_SOURCES_INCLUDE, sourcesToRead } from '../sources/source-rows';
import { statementTimeoutSeconds } from '../../common/request-budget';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';

type Obj = Record<string, any>;

/**
 * #563: "Check again" for one metric.
 *
 * Runs the checks of generation (`checkMetric`) on the metric as it is stored
 * now (in the document, or the fragment of a rejected proposal): the portable
 * form, the static checks and the dry run, which goes only through
 * `createValidatedMetricDryRunner` (`runValidatedQuery`, read-only), on the
 * connection of the datasets the formula uses. A formula over two connections
 * is not run (`not_checked`, #644).
 *
 * It records the check status, reason code and evidence, and stores the
 * portable formula when that is what passed. It never moves the metric in or
 * out of the model and never changes a review decision. Logs and audit hold
 * ids, the key, the outcome and timings: never the formula, SQL, a value or a
 * warehouse error.
 */
@Injectable()
export class MetricRecheckService {
  private readonly logger = new Logger(MetricRecheckService.name);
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

  /** Whether this element of this model is a metric. */
  async isMetric(semanticModelId: string, elementId: string): Promise<boolean> {
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id: elementId, semanticModelId }, select: { kind: true } });
    return row?.kind === 'metric';
  }

  async recheck(semanticModelId: string, elementId: string, expectedVersion: number | undefined, person: PersonActor) {
    const { id: userId } = person;
    const version = requireModelVersion(expectedVersion);
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { id: true, status: true, model: true, modelVersion: true, sources: MODEL_SOURCES_INCLUDE },
    });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    assertModelNotDeleting(model);
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id: elementId, semanticModelId, kind: 'metric' } });
    if (!row) throw new NotFoundException(`Metric ${elementId} not found in semantic model ${semanticModelId}`);
    if (model.modelVersion !== version) throwStaleModelVersion(model.modelVersion);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });

    const proposal = row.proposal as unknown as ElementProposal | null;
    const inDoc = extractElements(model.model).find((e) => e.kind === 'metric' && e.key === row.key);
    const fragment: Obj | null = row.inModel ? (inDoc?.fragment ?? null) : (proposal?.fragment ?? null);
    if (!fragment) {
      throw new ConflictException({ code: 'ELEMENT_NOT_FOUND_IN_MODEL', message: 'The metric is not in the model document' });
    }

    const { dataset: owner, name } = splitChildKey('metric', row.key);
    const dataset = owner || undefined;
    const sources = sourcesToRead(model);
    await this.connections.assertMayReadElement(person, sources, model.model, { kind: 'metric', key: row.key, dataset, fragment });

    const systemSettings = await this.systemSettings.getSettings();
    const settings = resolveSemanticModelSettings(systemSettings?.semanticModel);
    const { dryRun } = settings.metrics;
    const engineOptions = { statementTimeoutMs: statementTimeoutSeconds(settings.queryDatasets.testTimeoutSeconds) * 1000 };
    const source = metricSource(this.discovery, model.model, { name, fragment, dataset }, sources, engineOptions);
    const { databaseType } = source;
    const started = Date.now();
    const outcome = await checkMetric(
      metricProposalFromFragment(name, fragment, databaseType),
      source.context,
      {
        dryRunEnabled: dryRun.enabled,
        dryRun: source.dryRun,
        dryRunInEngine: source.dryRunInEngine,
        denyPatterns: resolveDataAgentSettings(systemSettings?.dataAgent).valueIndex.denyPatterns,
        // #620: a person may want a plain aggregate as a metric; only a generated one fails for it
        plainAggregate: row.origin === 'user' || row.editedByUser ? 'warn' : 'fail',
      },
      otherFormulas(model.model, row.key, databaseType),
    );
    const ms = Date.now() - started;
    const update = rowAfterMetricCheck(row, outcome, new Date());
    const nextFragment = fragmentAfterMetricCheck(fragment, outcome, databaseType);
    const nextDocument = nextFragment && row.inModel ? replaceElementFragment(model.model, 'metric', row.key, nextFragment) : null;
    const nextProposal = nextFragment && !row.inModel && proposal ? { ...proposal, fragment: nextFragment } : null;

    // Not once the budget of the request has ended: the 504 said that nothing was changed (#828)
    await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, semanticModelId, { action: 'metric_checked', actorUserId: userId, guard: this.connections.guard(person) }, async () => {
      const bumped = await tx.semanticModel.updateMany({
        where: { id: semanticModelId, modelVersion: version },
        data: { modelVersion: { increment: 1 }, ...(nextDocument ? { model: nextDocument as Prisma.InputJsonValue } : {}) },
      });
      if (bumped.count === 0) throwStaleModelVersion();
      await tx.semanticModelElement.update({
        where: { id: row.id },
        data: {
          checkStatus: update.checkStatus,
          reasonCode: update.reasonCode,
          evidence: update.evidence as Prisma.InputJsonValue,
          ...(nextProposal ? { proposal: nextProposal as unknown as Prisma.InputJsonValue } : {}),
        },
      });
    }));
    const newVersion = version + 1;
    announceModelChange(this.events, semanticModelId, userId);

    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'semantic_model.metric_rechecked',
        targetType: 'semantic_model',
        targetId: semanticModelId,
        meta: {
          semanticModelId,
          elementId: row.id,
          key: row.key,
          checkStatus: update.checkStatus,
          reasonCode: update.reasonCode,
          dryRun: outcome.evidence.checks.dry_run,
          ms,
          formulaChanged: nextFragment !== null,
          documentChanged: nextDocument !== null,
          modelVersion: newVersion,
        } as Prisma.InputJsonValue,
      },
    });
    this.logger.log(
      `Model ${semanticModelId}: metric ${row.key} rechecked: ${update.checkStatus}${update.reasonCode ? ` ${update.reasonCode}` : ''} ` +
        `(${ms} ms${nextFragment ? ', portable formula stored' : ''}, version ${newVersion})`,
    );

    const stored = await this.prisma.semanticModelElement.findUnique({ where: { id: row.id } });
    return { modelVersion: newVersion, element: recheckedElement(stored!, nextFragment ?? fragment, dataset ?? null) };
  }
}
