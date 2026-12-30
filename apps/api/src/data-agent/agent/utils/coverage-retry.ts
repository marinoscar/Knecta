import { Logger } from '@nestjs/common';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import type { PackAddition } from '../../../ontologies/grounding/grounding.service';
import type { DataAgentStateType } from '../state';
import type { ConceptCoverageInfo } from '../types';
import {
  checkConceptCoverage,
  conceptCoverageInfo,
  type ConceptCoverageOptions,
  type ConceptCoverageResult,
  type CoveredConcept,
} from './concept-coverage';
import { packState } from './pack-state';
import { traceErrorText } from '../../../llm/credential-redaction';

/**
 * The second look before a refusal (#852). The question's embedding can rank
 * the dataset that holds one of its concepts below the pack's limits. Before
 * the concept is reported as missing, code grounds once more on the missing
 * phrases alone and applies the same coverage rules to what it finds.
 *
 * Code only: no model call, and no model sees or lists a dataset. At most one
 * per run, whichever node needs it.
 */

const logger = new Logger('CoverageRetry');

/** What the check reads through; `dataAgent.guards.conceptCoverage.lookAgain.enabled` off gives none. */
export interface CoverageRetry {
  /** The context pack of the phrases alone. */
  lookAgain(phrases: string[]): Promise<ContextPack>;
  /** The run's pack with the datasets found, its joins resolved again. */
  extendPack(pack: ContextPack, addition: PackAddition): Promise<ContextPack>;
}

export interface CoverageDecision {
  coverage: ConceptCoverageResult;
  info: ConceptCoverageInfo;
  /** State update with the larger pack; null when the pack did not change. */
  recovered: ReturnType<typeof packState> | null;
}

/** The coverage of the question's concepts, looked up a second time when some are missing. */
export async function decideCoverage(
  requiredConcepts: unknown,
  state: Pick<DataAgentStateType, 'contextPack' | 'userQuestion' | 'conceptCoverage'>,
  retry: CoverageRetry | null,
  options: ConceptCoverageOptions = {},
): Promise<CoverageDecision> {
  const pack = state.contextPack;
  const coverage = checkConceptCoverage(requiredConcepts, pack, state.userQuestion, options);
  const earlier = state.conceptCoverage?.retried;
  const info: ConceptCoverageInfo = {
    ...(Array.isArray(requiredConcepts) ? conceptCoverageInfo(coverage) : { checked: false, missing: [] }),
    ...(earlier ? { retried: earlier } : {}),
  };
  const { missing } = coverage;
  // A concept the business model defines and has no data for is refused as such, never answered from another dataset
  if (missing.length === 0 || !retry || !pack || earlier || coverage.noDataYet?.length) return { coverage, info, recovered: null };

  const retried = { phrases: missing.length, recovered: 0 };
  try {
    const found = await retry.lookAgain(missing.map((c) => c.phrase));
    // Without the question: an input of a derived concept need not be in the user's words
    const located = checkConceptCoverage(missing, found, undefined, options)
      .covered.map((c) => ({ concept: c, at: datasetsOf(c, found) }))
      .filter((l) => l.at.datasets.length > 0);
    const isLocated = (phrase: string) => located.some((l) => l.concept.phrase === phrase);
    retried.recovered = missing.filter((c) => isLocated(c.phrase)).length;
    if (retried.recovered < missing.length) return { coverage, info: { ...info, retried }, recovered: null };

    const larger = await retry.extendPack(pack, {
      found,
      datasets: [...new Set(located.flatMap((l) => l.at.datasets))],
      metrics: [...new Set(located.flatMap((l) => l.at.metrics))],
    });
    // The pack that goes on must hold them by the same rules
    const after = checkConceptCoverage(requiredConcepts, larger, state.userQuestion, options);
    if (after.missing.length > 0) {
      retried.recovered = missing.filter((c) => !after.missing.some((m) => m.phrase === c.phrase)).length;
      return { coverage, info: { ...info, retried }, recovered: null };
    }
    return { coverage: after, info: { ...conceptCoverageInfo(after), retried }, recovered: packState(larger) };
  } catch (error) {
    logger.warn(`The second look for missing concepts failed: ${traceErrorText(error)}`);
    return { coverage, info: { ...info, retried: { phrases: missing.length, recovered: 0, failed: true } }, recovered: null };
  }
}

/** Where a covered concept is: the datasets to add, and the metric when one covers it. */
function datasetsOf(concept: CoveredConcept, pack: ContextPack): { datasets: string[]; metrics: string[] } {
  const { object } = concept;
  if (object === null) return { datasets: [], metrics: [] };
  const metric = pack.metrics.find((m) => m.name === object);
  if (metric) return { datasets: metric.datasets, metrics: [metric.name] };
  const dataset = pack.datasets.find((d) => object === d.name || object.startsWith(`${d.name}.`));
  if (dataset) return { datasets: [dataset.name], metrics: [] };
  // A name match ranked below the second pack's own limits
  const hit = pack.retrieval.find((h) => h.node === object && h.type !== 'metric');
  return { datasets: hit ? [hit.dataset ?? hit.node] : [], metrics: [] };
}
