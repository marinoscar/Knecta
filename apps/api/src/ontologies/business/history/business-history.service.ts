import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { itemNotFound } from '../../../access/access-items';
import { ensureBusinessHistory } from '../../../change-history/business-history';
import { lineageOfItem, readLatestState, readTimeline } from '../../../change-history/change-reads';
import type { ChangeItemData } from '../../../change-history/change-types';
import type { HistoryElementsQuery } from '../../../change-history/history-query';
import { answered, elementNotFound, HistoryReadService, type OpenedSubject } from '../../../change-history/history-read.service';
import { NOT_KNOWN, type UsedBy } from '../../../change-history/history-view';
import { PrismaService } from '../../../prisma/prisma.service';
import { readReferrers, readSubtypes } from '../business-concept-reads';

/** Concepts whose use is read at the same time. */
const AT_ONCE = 5;

/** CH.5 (#1166): the change history of the business layer of an ontology. Reads only, but for the first version of a layer without history. */
@Injectable()
export class BusinessHistoryService extends HistoryReadService {
  constructor(prisma: PrismaService) {
    super(prisma, 'business');
  }

  protected async find(id: string): Promise<OpenedSubject> {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id },
      select: { status: true, businessModel: { select: { version: true } } },
    });
    if (!ontology) throw itemNotFound('ontology', id);
    return { subject: { ontologyId: id }, currentVersion: ontology.businessModel?.version ?? 0, deleting: ontology.status === 'deleting' };
  }

  protected ensureHistory(tx: Prisma.TransactionClient, id: string): Promise<void> {
    return ensureBusinessHistory(tx, id);
  }

  /** The versions that changed the concept with this name, or the last one that had it. */
  async ofConcept(id: string, userId: string, name: string, query: HistoryElementsQuery) {
    await this.limit('element', userId);
    const opened = await this.open(id);
    const lineageId = (await this.liveConcept(id, name)) ?? (await lineageOfItem(this.prisma, opened.subject, { kind: 'concept', key: name })) ?? (await answered(this.lineageInState(id, name)));
    if (!lineageId) throw elementNotFound();
    return this.timeline(opened, readTimeline(this.prisma, opened.subject, lineageId, query));
  }

  /** The row id of a concept is its lineage. */
  private async liveConcept(ontologyId: string, name: string): Promise<string | null> {
    return (await this.prisma.ontologyConcept.findFirst({ where: { ontologyId, name }, select: { id: true } }))?.id ?? null;
  }

  private async lineageInState(ontologyId: string, name: string): Promise<string | null> {
    const { items } = await readLatestState(this.prisma, { ontologyId });
    for (const [lineageId, item] of items) if (item.kind === 'concept' && item.key === name) return lineageId;
    return null;
  }

  /** Of a concept: the other concepts that name it. Nothing tells which verified query or metric uses one. */
  protected async usedBy(id: string, items: readonly ChangeItemData[]): Promise<UsedBy[]> {
    const live = await this.prisma.ontologyConcept.findMany({
      where: { ontologyId: id, id: { in: items.filter((i) => i.kind === 'concept').map((i) => i.lineageId) } },
      select: { id: true, name: true },
    });
    const uses = new Map<string, UsedBy>();
    for (let i = 0; i < live.length; i += AT_ONCE) {
      await Promise.all(
        live.slice(i, i + AT_ONCE).map(async (c) => {
          const referrers = await readReferrers(this.prisma, id, c.name, await readSubtypes(this.prisma, id, c.name));
          uses.set(c.id, { ...NOT_KNOWN, concepts: referrers.length });
        }),
      );
    }
    return items.map((i) => uses.get(i.lineageId) ?? NOT_KNOWN);
  }
}
