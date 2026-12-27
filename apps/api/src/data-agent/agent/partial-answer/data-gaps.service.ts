import { Injectable, Logger } from '@nestjs/common';
import { errorKind } from '../../../common/utils/error-kind';
import { BusinessOntologyReadService } from '../../../ontologies/business/business-ontology-read.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { PoolBusyError, shortTransaction, TimeLimitError } from '../../../prisma/short-transaction';
import type { GapItem, RequiredConcept } from '../types';
import { checkConceptCoverage } from '../utils/concept-coverage';
import { dataGapsOf, matchingAttributes, type MatchedAttributes, type NeededConcepts, type UnresolvedConcepts, wantsData } from './partial-answer';

/**
 * Longest time anything waits for the read of the business model, and for the
 * write of one record. The database ends both before that
 * (`SHORT_TRANSACTION`): this one is for a database that does
 * not answer at all.
 */
export const DATA_GAPS_LIMIT_MS = 2000;
/** Unresolved items looked up for one answer, at most. */
const MAX_ITEMS = 10;
/** Longest time the comparison of names holds the process before other work runs. */
const HOLD_MS = 10;

/** The pack was built without the business model: nothing is known of its attributes. */
const NOT_READ = new Set(['business_terms_failed', 'business_terms_unavailable']);
const wasNotRead = (pack: NeededConcepts['pack']): boolean => !!pack?.warnings?.some((w) => NOT_READ.has(w));

/** Another lookup still runs in this process. */
class LookupRunningError extends Error {}

/** `work`, or `TimeLimitError` after `ms`. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeLimitError()), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

const MAY_BE_UNRESOLVED = new Set(['attribute', 'filter_value']);

/**
 * What to look up after an answer, or null: the question asked for no data, or
 * the models listed no attribute and no filter. Reads the kinds only, so the
 * answer does not wait: the pack is read after it is stored.
 */
export function neededConcepts(
  { plan, routing, routerConcepts }: Parameters<typeof wantsData>[0] & { routerConcepts?: unknown },
  pack: NeededConcepts['pack'],
  question: string,
): NeededConcepts | null {
  const requiredConcepts: unknown = plan?.requiredConcepts ?? routerConcepts;
  if (!Array.isArray(requiredConcepts) || !wantsData({ plan, routing }) || wasNotRead(pack)) return null;
  return requiredConcepts.some((c) => MAY_BE_UNRESOLVED.has(c?.kind)) ? { requiredConcepts, pack, question } : null;
}

/**
 * Finds and records the business attributes a question needed that have no
 * data (BF.6, #1233). What it reads reaches no prompt and no context pack.
 * Nothing here throws, and logs hold ids and error classes only.
 *
 * Spec: docs/specs/DATA_AGENT.md, "Partial answers and data gaps".
 */
@Injectable()
export class DataGapsService {
  private readonly logger = new Logger(DataGapsService.name);
  /** Changed by tests only. */
  limitMs = DATA_GAPS_LIMIT_MS;
  /** Lookups and writes of `record` that have not ended, also those nobody waits for any more. */
  private running = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly businessRead: BusinessOntologyReadService,
  ) {}

  /** Mode `on`: what the unresolved items of a question name, before it is answered; null when that cannot be read in time. */
  async gapsFor(ontologyId: string, messageId: string, asked: UnresolvedConcepts): Promise<MatchedAttributes | null> {
    try {
      return await within(this.limitMs, this.read(ontologyId, asked));
    } catch (error) {
      this.warn('read', messageId, error);
      return null;
    }
  }

  /**
   * After an answer was stored: writes `metadata.dataGaps` when there is a gap
   * and returns it. One lookup at a time in this process: while one runs, the
   * gaps of another answer are not recorded, so lookups never take more than
   * one connection and never queue.
   *
   * The write adds one key in the database to an answer that has ended as
   * `complete`, so it cannot undo another write, and does nothing when the
   * message is gone. The database undoes a write that is too slow.
   */
  async record(ontologyId: string, messageId: string, { requiredConcepts, pack, question }: NeededConcepts): Promise<GapItem[]> {
    try {
      if (this.running > 0) throw new LookupRunningError();
      return await this.counted(async () => {
        // The answer is sent first
        await new Promise((resolve) => setImmediate(resolve));
        const unresolved = checkConceptCoverage(requiredConcepts, pack, question).unresolved;
        if (unresolved.length === 0) return [];
        const read = this.counted(() => this.read(ontologyId, { unresolved, pack, question }));
        const gaps = dataGapsOf((await within(this.limitMs, read))?.gaps ?? []);
        if (gaps.length === 0) return [];
        const write = this.counted(() => this.write(messageId, gaps));
        return (await within(this.limitMs, write)) > 0 ? gaps : [];
      });
    } catch (error) {
      this.warn('recorded', messageId, error);
      return [];
    }
  }

  private async counted<T>(work: () => Promise<T>): Promise<T> {
    this.running += 1;
    try {
      return await work();
    } finally {
      this.running -= 1;
    }
  }

  private write(messageId: string, gaps: GapItem[]): Promise<number> {
    return shortTransaction(this.prisma, (tx, limited) =>
      limited(
        () => tx.$executeRaw`
          UPDATE data_chat_messages
          SET metadata = metadata || jsonb_build_object('dataGaps', ${JSON.stringify(gaps)}::jsonb)
          WHERE id = ${messageId}::uuid AND status = 'complete' AND jsonb_typeof(metadata) = 'object'`,
      ),
    );
  }

  /** Null when the pack was built without the business model. */
  private async read(ontologyId: string, { unresolved, pack, question }: UnresolvedConcepts): Promise<MatchedAttributes | null> {
    if (wasNotRead(pack)) return null;
    const end = performance.now() + this.limitMs;
    const looked: RequiredConcept[] = unresolved.slice(0, MAX_ITEMS);
    const concepts = await this.businessRead.attributesNamed(ontologyId, looked.map((c) => c.phrase), question);
    const { gaps, uncertain } = await this.inTurns(matchingAttributes(looked, question, concepts), end);
    return { gaps, uncertain: [...uncertain, ...unresolved.slice(MAX_ITEMS).map((c) => c.phrase)] };
  }

  /** Runs the steps with a pause for other work between them, and stops at `end`: nobody waits for the result any more. */
  private async inTurns<T>(steps: Generator<void, T>, end: number): Promise<T> {
    let since = performance.now();
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done) return step.value;
      if (performance.now() - since < HOLD_MS) continue;
      await new Promise((resolve) => setImmediate(resolve));
      since = performance.now();
      if (since > end) throw new TimeLimitError();
    }
  }

  private warn(what: 'read' | 'recorded', messageId: string, error: unknown): void {
    const why =
      error instanceof TimeLimitError ? 'time limit' : error instanceof LookupRunningError || error instanceof PoolBusyError ? 'busy' : errorKind(error);
    this.logger.warn(`Data gaps of answer ${messageId} not ${what} (${why})`);
  }
}
