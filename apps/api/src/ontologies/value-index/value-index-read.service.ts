import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ValueIndexService } from './value-index.service';
import type { FieldTimeRange } from './value-index.types';

/**
 * Reads the date ranges of time fields (#854) for grounding. The ranges are
 * warehouse values: they reach a context pack only, never a route, a log line
 * or an audit row.
 */
@Injectable()
export class ValueIndexReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly valueIndexService: ValueIndexService,
  ) {}

  /**
   * The stored range of each given time field, in the order given. A field
   * without one (never read, not readable, or a column without a date) is left
   * out. Empty when the index is off.
   */
  async timeRanges(
    ontologyId: string,
    fields: ReadonlyArray<{ dataset: string; field: string }>,
    enabled?: boolean,
  ): Promise<FieldTimeRange[]> {
    if (fields.length === 0) return [];
    if (enabled === undefined) enabled = (await this.valueIndexService.getSettings()).enabled;
    if (!enabled) return [];
    const rows = await this.prisma.ontologyFieldValueStat.findMany({
      where: { ontologyId, datasetName: { in: [...new Set(fields.map((f) => f.dataset))] }, rangeMin: { not: null } },
      select: { datasetName: true, fieldName: true, rangeMin: true, rangeMax: true, rangeRefreshedAt: true },
    });
    const byField = new Map(rows.map((r) => [JSON.stringify([r.datasetName, r.fieldName]), r]));
    return fields.flatMap(({ dataset, field }) => {
      const row = byField.get(JSON.stringify([dataset, field]));
      if (!row?.rangeMin || !row.rangeMax || !row.rangeRefreshedAt) return [];
      return [{ dataset, field, min: row.rangeMin, max: row.rangeMax, refreshedAt: row.rangeRefreshedAt.toISOString() }];
    });
  }
}
