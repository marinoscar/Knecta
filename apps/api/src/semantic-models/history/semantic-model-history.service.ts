import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { itemNotFound } from '../../access/access-items';
import { answered, elementNotFound, HistoryReadService, type OpenedSubject } from '../../change-history/history-read.service';
import { lineageOfItem, newestItems, readLatestState, readTimeline } from '../../change-history/change-reads';
import type { ChangeItemData } from '../../change-history/change-types';
import type { HistoryElementsQuery } from '../../change-history/history-query';
import type { UsedBy } from '../../change-history/history-view';
import { ensureModelHistory } from '../../change-history/model-history';
import { readElementUses } from '../../ontologies/field-dependents';
import { PrismaService } from '../../prisma/prisma.service';
import { MODEL_SOURCES_INCLUDE, sourcesToRead } from '../sources/source-rows';

/** CH.5 (#1166): the change history of a semantic model. Reads only, but for the first version of a model without history. */
@Injectable()
export class SemanticModelHistoryService extends HistoryReadService {
  constructor(prisma: PrismaService) {
    super(prisma, 'semantic-model');
  }

  protected async find(id: string): Promise<OpenedSubject> {
    const model = await this.prisma.semanticModel.findUnique({ where: { id }, select: { modelVersion: true, status: true } });
    if (!model) throw itemNotFound('semantic_model', id);
    return { subject: { semanticModelId: id }, currentVersion: model.modelVersion, deleting: model.status === 'deleting' };
  }

  protected ensureHistory(tx: Prisma.TransactionClient, id: string): Promise<void> {
    return ensureModelHistory(tx, id);
  }

  /** The versions that changed the element with this row id, now or before it was removed. */
  async ofElement(id: string, userId: string, elementId: string, query: HistoryElementsQuery) {
    await this.limit('element', userId);
    const opened = await this.open(id);
    const lineageId = (await lineageOfItem(this.prisma, opened.subject, { elementId })) ?? (await answered(this.lineageOfRow(id, elementId)));
    if (!lineageId) throw elementNotFound();
    return this.timeline(opened, readTimeline(this.prisma, opened.subject, lineageId, query));
  }

  /** An element that no version changed is known by its row, in the newest state. */
  private async lineageOfRow(id: string, elementId: string): Promise<string | null> {
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id: elementId, semanticModelId: id }, select: { kind: true, key: true } });
    if (!row) return null;
    const { items } = await readLatestState(this.prisma, { semanticModelId: id });
    for (const [lineageId, item] of items) if (item.elementId === elementId) return lineageId;
    for (const [lineageId, item] of items) if (item.kind === row.kind && item.key === row.key) return lineageId;
    return null;
  }

  protected async usedBy(id: string, items: readonly ChangeItemData[]): Promise<UsedBy[]> {
    const newest = await newestItems(this.prisma, { semanticModelId: id }, items.map((i) => i.lineageId));
    const last = items.map((i) => newest.get(i.lineageId) ?? i);
    const [model, rows] = await Promise.all([
      this.prisma.semanticModel.findUnique({ where: { id }, select: { model: true, sources: MODEL_SOURCES_INCLUDE } }),
      this.prisma.semanticModelElement.findMany({
        where: { semanticModelId: id, id: { in: last.flatMap((i) => i.elementId ?? []) } },
        select: { id: true, key: true },
      }),
    ]);
    const keys = new Map(rows.map((r) => [r.id, r.key]));
    // Its name today: that of its row, which a rename keeps. A removed one has none: its name may be of another by now
    const wanted = last.map((l, i) => ({ kind: items[i].kind, key: keys.get(l.elementId ?? '') ?? (l.change === 'removed' ? '' : l.key) }));
    return readElementUses(this.prisma, { semanticModelId: id, model: model?.model, sources: sourcesToRead({ sources: model?.sources }) }, wanted);
  }
}
