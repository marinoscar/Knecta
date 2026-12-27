import { Injectable, Logger } from '@nestjs/common';
import { errorKind } from '../../../common/utils/error-kind';
import { BusinessOntologyReadService } from '../../../ontologies/business/business-ontology-read.service';
import { PrismaService } from '../../../prisma/prisma.service';
import type { GapItem } from '../types';
import { checkConceptCoverage } from '../utils/concept-coverage';
import { dataGapsOf, gapsOf, type NeededConcepts, type NeededGap } from './partial-answer';

/** Longest time the business model is read for one answer, and one record is written. */
export const DATA_GAPS_LIMIT_MS = 2000;
/** Unresolved items looked up for one answer, at most. */
const MAX_ITEMS = 10;

/** The pack was built without the business model: nothing is known of its attributes. */
const NOT_READ = new Set(['business_terms_failed', 'business_terms_unavailable']);

class TimeLimitError extends Error {}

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

/** What to look up after an answer, or null: the check did not run, or everything has data. Never throws. */
export function neededConcepts(requiredConcepts: unknown, pack: NeededConcepts['pack'], question: string): NeededConcepts | null {
  try {
    if (!Array.isArray(requiredConcepts) || requiredConcepts.length === 0) return null;
    if (pack?.warnings?.some((w) => NOT_READ.has(w))) return null;
    return checkConceptCoverage(requiredConcepts, pack, question).unresolved.length > 0 ? { requiredConcepts, pack, question } : null;
  } catch {
    return null;
  }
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

  constructor(
    private readonly prisma: PrismaService,
    private readonly businessRead: BusinessOntologyReadService,
  ) {}

  /** Mode `on`: the gaps of a question before it is answered; none when they cannot be read in time. */
  async gapsFor(ontologyId: string, messageId: string, needed: NeededConcepts): Promise<NeededGap[]> {
    try {
      return await within(this.limitMs, this.read(ontologyId, needed));
    } catch (error) {
      this.warn('read', messageId, error);
      return [];
    }
  }

  /**
   * After an answer was stored: writes `metadata.dataGaps` when there is a gap
   * and returns it. The write adds one key in the database to an answer that
   * has ended as `complete`, so it cannot undo another write, and does nothing
   * when the message is gone.
   */
  async record(ontologyId: string, messageId: string, needed: NeededConcepts): Promise<GapItem[]> {
    try {
      // The answer is sent first
      await new Promise((resolve) => setImmediate(resolve));
      const gaps = dataGapsOf(await within(this.limitMs, this.read(ontologyId, needed)));
      if (gaps.length === 0) return [];
      const written = await within(
        this.limitMs,
        this.prisma.$executeRaw`
          UPDATE data_chat_messages
          SET metadata = metadata || jsonb_build_object('dataGaps', ${JSON.stringify(gaps)}::jsonb)
          WHERE id = ${messageId}::uuid AND status = 'complete' AND jsonb_typeof(metadata) = 'object'`,
      );
      return written > 0 ? gaps : [];
    } catch (error) {
      this.warn('recorded', messageId, error);
      return [];
    }
  }

  private async read(ontologyId: string, { requiredConcepts, pack, question }: NeededConcepts): Promise<NeededGap[]> {
    if (pack?.warnings?.some((w) => NOT_READ.has(w))) return [];
    const unresolved = checkConceptCoverage(requiredConcepts, pack, question).unresolved.slice(0, MAX_ITEMS);
    if (unresolved.length === 0) return [];
    const concepts = await this.businessRead.attributesNamed(ontologyId, unresolved.map((c) => c.phrase), question);
    return gapsOf(unresolved, question, concepts);
  }

  private warn(what: 'read' | 'recorded', messageId: string, error: unknown): void {
    const why = error instanceof TimeLimitError ? 'time limit' : errorKind(error);
    this.logger.warn(`Data gaps of answer ${messageId} not ${what} (${why})`);
  }
}
