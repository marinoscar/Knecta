import { HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings, resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import type { ProfileSettings } from '../agent/profile/table-profile';
import { planTimeFlags, type TimeFlagDecision, type TimeFlagReason } from '../agent/utils/time-flag-plan';
import { SemanticModelElementsService } from '../elements/semantic-model-elements.service';
import { probeTimeFlag } from './time-flag-probe';
import { extractElements } from '../elements/element-document';
import { connectionOfDataset } from '../sources/run-sources';
import { MODEL_SOURCES_INCLUDE, sourcesToRead } from '../sources/source-rows';

export interface TimeFlagField {
  /** `dataset.field` */
  key: string;
  decision: TimeFlagDecision;
  reason: TimeFlagReason;
}

export interface TimeFlagModelResult {
  modelId: string;
  /** Every field that had the flag, in document order. */
  fields: TimeFlagField[];
  /** True when the model was written (never on a dry run). */
  written: boolean;
  modelVersion: number;
}

export interface TimeFlagFixResult {
  scanned: number;
  models: TimeFlagModelResult[];
  failed: { modelId: string; reason: string }[];
}

/**
 * #561: clears wrong time flags on stored semantic models, once, from
 * `scripts/fix-time-flags.mjs`. Plans each model from its recorded data
 * types, reads the values of flagged text columns to look for a date format
 * (read-only), and writes a changed model once through
 * `SemanticModelElementsService`. No LLM call and no ontology rebuild.
 * Logs and results hold ids, field names and reason codes, never a value.
 */
@Injectable()
export class TimeFlagFixService {
  private readonly logger = new Logger(TimeFlagFixService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly systemSettings: SystemSettingsService,
    private readonly elements: SemanticModelElementsService,
  ) {}

  /** Every model, or one. A failing model is reported and does not stop the others. */
  async fixAll(opts: { modelId?: string; dryRun?: boolean } = {}): Promise<TimeFlagFixResult> {
    const settings = await this.profileSettings();
    const ids = opts.modelId
      ? [opts.modelId]
      : (await this.prisma.semanticModel.findMany({ where: { status: { not: 'deleting' } }, select: { id: true }, orderBy: { createdAt: 'asc' } })).map((m) => m.id);
    const result: TimeFlagFixResult = { scanned: ids.length, models: [], failed: [] };
    for (const modelId of ids) {
      try {
        result.models.push(await this.fixModel(modelId, settings, opts.dryRun === true));
      } catch (error) {
        result.failed.push({ modelId, reason: failureReason(error) });
      }
    }
    return result;
  }

  private async fixModel(modelId: string, settings: ProfileSettings, dryRun: boolean): Promise<TimeFlagModelResult> {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
      select: { id: true, model: true, modelVersion: true, sources: MODEL_SOURCES_INCLUDE },
    });
    if (!model) throw new NotFoundException({ code: 'MODEL_NOT_FOUND', message: 'No semantic model has this id' });

    const elements = extractElements(model.model);
    const connectionOf = (field: string) => {
      const name = elements.find((e) => e.kind === 'field' && e.key === field)?.dataset;
      return connectionOfDataset(elements.find((e) => e.kind === 'dataset' && e.key === name)?.fragment, sourcesToRead(model));
    };
    const fields: TimeFlagField[] = [];
    for (const planned of planTimeFlags(model.model)) {
      if (planned.decision !== 'probe') {
        fields.push({ key: planned.key, decision: planned.decision, reason: planned.reason! });
        continue;
      }
      const at = connectionOf(planned.key);
      const probe = await probeTimeFlag(this.discovery, at && { connectionId: at.connectionId, databaseName: at.database }, planned, settings);
      if (probe.error) this.logger.warn(`Model ${modelId}: ${planned.key} could not be probed (${probe.error})`);
      fields.push({ key: planned.key, decision: probe.decision, reason: probe.reason });
    }

    const count = (decision: TimeFlagDecision) => fields.filter((f) => f.decision === decision).length;
    const toClear = fields.filter((f) => f.decision === 'clear').map((f) => f.key);
    if (dryRun || toClear.length === 0) {
      return { modelId, fields, written: false, modelVersion: model.modelVersion };
    }
    // The version read with the plan: an edit made meanwhile refuses the write
    const { modelVersion } = await this.elements.clearTimeFlags(modelId, toClear, model.modelVersion, {
      kept: count('keep'),
      left: count('left'),
    });
    return { modelId, fields, written: true, modelVersion };
  }

  /** The settings the profile step of a generation run reads. */
  private async profileSettings(): Promise<ProfileSettings> {
    const settings = await this.systemSettings.getSettings();
    const { sampleRows, maxSampleValues } = resolveSemanticModelSettings(settings?.semanticModel).profiling;
    return { sampleRows, maxSampleValues, denyPatterns: resolveDataAgentSettings(settings?.dataAgent).valueIndex.denyPatterns };
  }
}

/** The code and message of an error this API raised; only the class name of any other (Prisma quotes the document). */
function failureReason(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body === 'object' && 'code' in body) return `${String(body.code)}: ${error.message}`;
  }
  return error instanceof Error ? error.constructor.name : 'Error';
}
