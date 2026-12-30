import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { transactionLimits } from '../../../common/request-budget';
import { pacer } from '../../../common/utils/yield-to-event-loop';
import { PrismaService } from '../../../prisma/prisma.service';
import { SemanticModelSourcesService } from '../../sources/semantic-model-sources.service';
import { CONTEXT_KIND_SELECT, withKind } from '../context-part-kind';
import type { ContextPartKind } from '../context-parts';
import { sectionMatcher, type MatchableSection, type SectionMatch } from './match-sections';
import { modelVocabulary } from './section-vocabulary';
import { SECTIONS_SPLITTER_VERSION, sectionHash, sectionIdOf, splitSections } from './split-sections';

/** How many sections of a part there are, and how many are about some table. */
export interface SectionCounts {
  total: number;
  general: number;
  targeted: number;
}

/** A part whose text is split. */
export interface SectionPart {
  id: string;
  kind: ContextPartKind;
  title: string;
  text: string;
  /** Of a PDF Knecta read. */
  pageStarts: unknown;
}

/** Sections read or written at once: some megabytes at most, and others run in between. */
const BATCH_ROWS = 250;

/**
 * Of the transaction that splits one stored part, which a `GET` can wait for:
 * well within the limit of the proxy. 20 million characters take some seconds.
 */
const SPLIT_TRANSACTION_OPTIONS = { timeout: 40_000, maxWait: 5_000 } as const;

/** Parts never split, or split by older rules. A newer version of the API may have split one already. */
const NOT_SPLIT = { OR: [{ sectionsSplitterVersion: null }, { sectionsSplitterVersion: { lt: SECTIONS_SPLITTER_VERSION } }] } satisfies Prisma.SemanticModelContextPartWhereInput;

type Tx = Prisma.TransactionClient;

/**
 * The sections of context parts (SCE.4, #1338): their text in pieces, and the
 * tables each piece is about. They are made from the text of a part and the
 * datasets of its model, so nothing is lost when they are made again, and they
 * are no part of the change history.
 *
 * A write of a text empties `sectionsSplitterVersion` of its part, and
 * `splitPending` in the same transaction makes the sections. A part without them
 * (written before they existed) gets them with the first read that needs them,
 * and so does a match made at an older version of the model. Whatever reads the
 * sections of a model calls `refresh` first.
 *
 * A text, a heading and the name of a table are never logged or audited.
 */
@Injectable()
export class ContextSectionsService {
  private readonly sources: SemanticModelSourcesService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() sources?: SemanticModelSourcesService,
  ) {
    this.sources = sources ?? new SemanticModelSourcesService(prisma);
  }

  /**
   * Makes the sections of a part again, from its text as the caller has just
   * stored or read it in this transaction, which needs the limits of a bulk
   * write. They are not matched yet. Nothing happens for a part that is gone.
   */
  async rewrite(tx: Tx, part: SectionPart): Promise<void> {
    // First, for its lock: of two writers of one part, one waits
    const { count } = await tx.semanticModelContextPart.updateMany({ where: { id: part.id }, data: { sectionsSplitterVersion: SECTIONS_SPLITTER_VERSION } });
    if (count === 0) return;
    await tx.semanticModelContextSection.deleteMany({ where: { partId: part.id } });
    let position = 0;
    let rows: Prisma.SemanticModelContextSectionCreateManyInput[] = [];
    const store = async () => {
      if (rows.length > 0) await tx.semanticModelContextSection.createMany({ data: rows });
      rows = [];
    };
    const pause = pacer();
    for (const section of splitSections({ ...part, pageStarts: Array.isArray(part.pageStarts) ? (part.pageStarts as number[]) : null })) {
      const contentHash = sectionHash(section.text);
      rows.push({ ...section, id: sectionIdOf(part.id, position, contentHash), partId: part.id, position: position++, chars: section.text.length, contentHash });
      if (rows.length >= BATCH_ROWS) await store();
      await pause();
    }
    await store();
  }

  /** Splits the parts of `where` that need it. */
  async splitPending(tx: Tx, where: Prisma.SemanticModelContextPartWhereInput): Promise<void> {
    const parts = await tx.semanticModelContextPart.findMany({ where: { ...where, ...NOT_SPLIT }, select: { id: true } });
    for (const { id } of parts) {
      // The lock first, and then the text: another writer may have changed it
      const { count } = await tx.semanticModelContextPart.updateMany({ where: { id, ...NOT_SPLIT }, data: { sectionsSplitterVersion: SECTIONS_SPLITTER_VERSION } });
      const part = count > 0 && (await tx.semanticModelContextPart.findUnique({ where: { id }, select: { id: true, ...CONTEXT_KIND_SELECT, title: true, text: true, pageStarts: true } }));
      if (part) await this.rewrite(tx, withKind(part));
    }
  }

  /** Splits one stored part, if it needs it. */
  async splitPart(id: string): Promise<void> {
    await this.prisma.$transaction((tx) => this.splitPending(tx, { id }), transactionLimits(SPLIT_TRANSACTION_OPTIONS));
  }

  /** The sections of the saved context of a model as they should be: every part split, and matched with its datasets of now. */
  async refresh(semanticModelId: string): Promise<void> {
    const pending = await this.prisma.semanticModelContextPart.findMany({ where: { semanticModelId, ...NOT_SPLIT }, select: { id: true } });
    for (const { id } of pending) await this.splitPart(id);
    await this.matchModel(semanticModelId);
  }

  /** One section of the saved context of a model, by its id; null when there is none. */
  async sectionOf(semanticModelId: string, id: string) {
    await this.refresh(semanticModelId);
    const section = await this.prisma.semanticModelContextSection.findFirst({
      where: { id, part: { semanticModelId } },
      select: { id: true, heading: true, pageFrom: true, pageTo: true, text: true, part: { select: { id: true, title: true, fileName: true, ...CONTEXT_KIND_SELECT } } },
    });
    return section && { ...section, part: withKind(section.part) };
  }

  /**
   * The sections of a draft in the order of its context, some at a time: a part
   * never split is split first. A file that is still read has none yet.
   */
  async *ofDraft(draftId: string): AsyncGenerator<MatchableSection[]> {
    const parts = await this.prisma.semanticModelContextPart.findMany({
      where: { draftId },
      select: { id: true, sectionsSplitterVersion: true },
      orderBy: { position: 'asc' },
    });
    for (const { id, sectionsSplitterVersion } of parts) {
      if ((sectionsSplitterVersion ?? 0) < SECTIONS_SPLITTER_VERSION) await this.splitPart(id);
      for (let after = -1; ; ) {
        const rows = await this.prisma.semanticModelContextSection.findMany({
          where: { partId: id, position: { gt: after } },
          select: { heading: true, text: true, position: true },
          orderBy: { position: 'asc' },
          take: BATCH_ROWS,
        });
        if (rows.length > 0) yield rows;
        if (rows.length < BATCH_ROWS) break;
        after = rows[rows.length - 1].position;
      }
    }
  }

  /** By part; a part without a section, such as a file that could not be read, is not in the map. */
  async countsOf(partIds: readonly string[]): Promise<Map<string, SectionCounts>> {
    const counts = new Map<string, SectionCounts>();
    if (partIds.length === 0) return counts;
    const rows = await this.prisma.semanticModelContextSection.groupBy({ by: ['partId', 'scope'], where: { partId: { in: [...partIds] } }, _count: { _all: true } });
    for (const { partId, scope, _count } of rows) {
      const count = counts.get(partId) ?? { total: 0, general: 0, targeted: 0 };
      count[scope] = _count._all;
      count.total += _count._all;
      counts.set(partId, count);
    }
    return counts;
  }

  /**
   * Matches the sections whose match is older than the model. Every change of
   * the datasets or sources raises its version, so no writer has to tell. Each
   * row holds the version it was matched at: a match that stops half way goes on
   * with the next read, and an older one never replaces a newer one.
   */
  private async matchModel(semanticModelId: string): Promise<void> {
    const now = await this.prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { modelVersion: true } });
    // What a person typed is general, whatever it names
    const files = await this.prisma.semanticModelContextPart.findMany({ where: { semanticModelId, kind: { not: 'text' } }, select: { id: true } });
    if (!now || files.length === 0) return;
    const behind = (version: number) =>
      ({
        partId: { in: files.map((f) => f.id) },
        OR: [{ matchedAtModelVersion: null }, { matchedAtModelVersion: { lt: version } }],
      }) satisfies Prisma.SemanticModelContextSectionWhereInput;
    if ((await this.prisma.semanticModelContextSection.count({ where: behind(now.modelVersion) })) === 0) return;

    // The document with its own version: it may have changed since
    const model = await this.prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { model: true, modelVersion: true } });
    if (!model) return;
    const { modelVersion } = model;
    const match = sectionMatcher(modelVocabulary(model.model, await this.sources.sourcesOf(semanticModelId)));
    const pause = pacer();
    for (const { id: partId } of files) {
      // In the order of the index on part and position: a batch then reads its own rows only, however many sections there are
      for (let after = -1; ; ) {
        const rows = await this.prisma.semanticModelContextSection.findMany({
          where: { ...behind(modelVersion), partId, position: { gt: after } },
          select: { id: true, position: true, heading: true, text: true },
          orderBy: { position: 'asc' },
          take: BATCH_ROWS,
        });
        if (rows.length === 0) break;
        after = rows[rows.length - 1].position;
        const matches: (SectionMatch & { id: string })[] = [];
        for (const { id, heading, text } of rows) {
          matches.push({ id, ...match({ heading, text }) });
          await pause();
        }
        await this.storeMatches(matches, modelVersion);
      }
    }
  }

  /** One statement for a batch, whose values are one JSON parameter. */
  private async storeMatches(matches: readonly (SectionMatch & { id: string })[], modelVersion: number): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE semantic_model_context_sections AS s
      SET scope = m.scope::"SemanticContextSectionScope", targets = m.targets, matched_at_model_version = ${modelVersion}
      FROM json_to_recordset(${JSON.stringify(matches)}::text::json) AS m(id uuid, scope text, targets jsonb)
      WHERE s.id = m.id AND (s.matched_at_model_version IS NULL OR s.matched_at_model_version < ${modelVersion})`;
  }
}
