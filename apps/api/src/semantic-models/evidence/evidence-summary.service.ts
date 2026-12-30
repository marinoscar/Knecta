import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SQL_FILE_PARTS } from '../context/context-part-kind';
import type { ClaimKind, EvidenceReadSummary, EvidenceSourceKind } from './claims';
import { EvidenceStore, type StoredEvidenceRead } from './evidence-store';

export interface EvidenceSummarySource {
  sourceKind: EvidenceSourceKind;
  sourceKey: string | null;
  connectionId: string | null;
  partId: string | null;
  title: string | null;
  status: StoredEvidenceRead['status'];
  code: string | null;
  statementsRead: number;
  statementsParsed: number;
  failed: EvidenceReadSummary['failed'];
  claims: Partial<Record<ClaimKind, number>>;
  runId: string | null;
  durationMs: number;
  readAt: Date;
}

export interface EvidenceSummary {
  semanticModelId: string;
  claims: Partial<Record<ClaimKind, number>>;
  sources: EvidenceSummarySource[];
}

/** What a model learned from SQL, in counts (#1347): never an expression, a view name or a statement. */
@Injectable()
export class EvidenceSummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: EvidenceStore,
  ) {}

  async summary(semanticModelId: string): Promise<EvidenceSummary> {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { id: true, sources: { select: { key: true, connectionId: true } }, contextParts: { where: SQL_FILE_PARTS, select: { id: true, title: true } } },
    });
    if (!model) throw new NotFoundException(`Semantic model with ID ${semanticModelId} not found`);
    const [reads, counts] = await Promise.all([this.store.latestReads(semanticModelId), this.store.countClaims(semanticModelId)]);
    const titles = new Map(model.contextParts.map((p) => [p.id, p.title]));

    // One history per connection, whatever its number of sources
    const connectionOf = new Map(model.sources.map((s) => [s.key, s.connectionId]));
    const idOf = (s: { sourceKind: string; sourceKey: string | null; sourceRef: string; connectionId?: string | null }) =>
      JSON.stringify([s.sourceKind, s.sourceKind === 'query_history' ? (s.connectionId ?? connectionOf.get(s.sourceKey ?? '') ?? s.sourceKey) : s.sourceKey, s.sourceRef]);
    const claims: EvidenceSummary['claims'] = {};
    const bySource = new Map<string, EvidenceSummary['claims']>();
    for (const c of counts) {
      // A file that left the context: its claims go with the next run
      if (c.sourceKind === 'sql_file' && !titles.has(c.sourceRef)) continue;
      claims[c.kind] = (claims[c.kind] ?? 0) + c.claims;
      const known = bySource.get(idOf(c));
      bySource.set(idOf(c), { ...known, [c.kind]: (known?.[c.kind] ?? 0) + c.claims });
    }
    const newest = new Set<string>();
    const sources = reads
      // Newest first: of a connection whose first source changed, the older one goes
      .filter((r) => !newest.has(idOf(r)) && newest.add(idOf(r)))
      .filter((r) => r.sourceKind !== 'sql_file' || titles.has(r.sourceRef))
      .map((r): EvidenceSummarySource => {
        const isFile = r.sourceKind === 'sql_file';
        return {
          sourceKind: r.sourceKind,
          sourceKey: r.sourceKey,
          connectionId: r.connectionId,
          partId: isFile ? r.sourceRef : null,
          title: isFile ? (titles.get(r.sourceRef) ?? null) : null,
          status: r.status,
          code: r.code,
          statementsRead: r.read,
          statementsParsed: r.parsed,
          failed: r.failed,
          claims: bySource.get(idOf(r)) ?? {},
          runId: r.runId,
          durationMs: r.durationMs,
          readAt: r.createdAt,
        };
      });
    return { semanticModelId, claims, sources };
  }
}
