import { HttpException, HttpStatus, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { PersonActor } from '../../access/access-actor';
import { requestBudgetSignal } from '../../common/request-budget';
import { pacer, runYielding } from '../../common/utils/yield-to-event-loop';
import { RateLimiter } from '../../oauth/rate-limiter';
import { PrismaService } from '../../prisma/prisma.service';
import { ModelConnections } from '../access/model-connections';
import { SemanticModelSourcesService } from '../sources/semantic-model-sources.service';
import type { ContextPartWrite } from './context-parts';
import { differingSections, partChanges, TouchableModel, type ComparedPart, type ContextChangeKind, type Touched } from './context-impact';
import { GenerationContextService } from './generation-context.service';
import { NAMES_WAIT_IN_REQUEST_MS, SchemaTablesService } from './schema-tables.service';
import { sectionMatcher, type MatchableSection, type SectionMatch } from './sections/match-sections';
import { modelVocabulary, placesOf } from './sections/section-vocabulary';

export const CONTEXT_IMPACT_RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;

export interface ContextImpactChange extends Touched {
  kind: ContextChangeKind;
  /** The stored part; null for an added one. */
  partId: string | null;
  title: string;
}

/** `POST /api/semantic-models/:id/context/impact`. */
export interface ContextImpact extends Touched {
  changes: ContextImpactChange[];
  /** `PUT …/context` with these parts would write nothing. */
  unchanged: boolean;
}

/**
 * SCE.7 (#1341): what a new context would touch, before it is saved. In code,
 * from the texts and the datasets of the model as it is now, so an older model
 * whose sections were never made and a dataset renamed since are no special
 * cases. Writes nothing, calls no model and reads no row of a table. Holds
 * texts, titles and names of tables: nothing of it is logged or audited.
 */
@Injectable()
export class ContextImpactService {
  readonly limiter = new RateLimiter('semantic-model.context-impact', CONTEXT_IMPACT_RATE_LIMIT, RATE_WINDOW_MS);
  private readonly sources: SemanticModelSourcesService;
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly context: GenerationContextService,
    private readonly schemaTables: SchemaTablesService,
    @Optional() sources?: SemanticModelSourcesService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
    this.sources = sources ?? new SemanticModelSourcesService(prisma);
  }

  async impact(modelId: string, parts: ContextPartWrite[], person: PersonActor): Promise<ContextImpact> {
    const { id: userId } = person;
    await this.checkRateLimit(userId);
    const { current, next, unchanged } = await this.context.preview(modelId, parts, userId);
    const before = current.map((part): ComparedPart => ({ ...part, pageStarts: part.pageStarts as number[] | null }));
    // A file that was uploaded and waits to be saved is an added part: it is not in `before`
    const after = next.map(({ stored, file, ...part }): ComparedPart => ({ ...part, id: stored?.id ?? null, pageStarts: file?.pageStarts ?? null }));
    const model = await this.prisma.semanticModel.findUnique({ where: { id: modelId }, select: { model: true } });
    if (!model) throw new NotFoundException(`Semantic model with ID ${modelId} not found`);
    const sources = await this.sources.sourcesOf(modelId);
    const touchable = new TouchableModel(model.model, sources);

    const signal = requestBudgetSignal();
    const changes = partChanges(before, after);
    const differing: MatchableSection[][] = [];
    for (const change of changes) {
      differing.push(await runYielding(differingSections(change)));
      signal?.throwIfAborted();
    }
    // As a run reads the sections: with the names of the tables beside those of the model
    let vocabulary = modelVocabulary(model.model, sources);
    if (differing.some((sections) => sections.some(({ kind }) => kind !== 'text'))) {
      const { tables } = await this.schemaTables.othersThan(await this.connections.usable(person, placesOf(vocabulary, sources)), { waitMs: NAMES_WAIT_IN_REQUEST_MS, signal });
      vocabulary = [...vocabulary, ...tables];
    }
    const match = sectionMatcher(vocabulary);
    const pause = pacer();
    const answer: ContextImpactChange[] = [];
    for (const [i, { kind, before: was, after: now }] of changes.entries()) {
      const matches: SectionMatch[] = [];
      for (const section of differing[i]) {
        matches.push(match(section));
        await pause();
        signal?.throwIfAborted();
      }
      answer.push({ kind, partId: was?.id ?? null, title: (now ?? was)!.title, ...touchable.touchedBy(matches) });
    }
    return { changes: answer, ...touchable.all(answer), unchanged };
  }

  private async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (hit.allowed) return;
    throw new HttpException(
      { code: 'TOO_MANY_REQUESTS', message: 'Too many requests; try again later', details: { retryAfterSeconds: hit.retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
