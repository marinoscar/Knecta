import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { PersonActor } from '../../access/access-actor';
import { CatalogService, type CatalogPartial, type CatalogTableItem } from '../../catalog/catalog.service';
import type { CatalogTableType } from '../../catalog/dto/catalog.dto';
import { comparatorFor } from '../../catalog/sort-tables';
import { totalPagesOf } from '../../common/utils/paging';
import { pacer } from '../../common/utils/yield-to-event-loop';
import { RateLimiter } from '../../oauth/rate-limiter';
import { ContextSectionsService } from '../context/sections/context-sections.service';
import { tablesNamedIn } from '../context/sections/match-sections';
import { TableNameCollector } from '../context/sections/table-names';
import type { DraftDocumentTablesQuery } from '../dto/model-draft.dto';
import type { TableReference } from '../sources/run-selection';
import { ModelDraftsService } from './model-drafts.service';

const REQUESTS_PER_MINUTE = 30;

/** A table that the context of a draft names. */
export interface DraftDocumentTable extends TableReference {
  connectionName: string;
  dbType: string;
  type: CatalogTableType;
  /** How many sections name it. */
  sections: number;
}

export interface DraftDocumentTablesPage {
  items: DraftDocumentTable[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  partial: CatalogPartial[];
  namesRead: number;
  namesCut: boolean;
}

/**
 * "In your documents" of the table step (SCE.9, #1343): the tables of a draft's
 * connections that its context names; a connection the person does not reach
 * any more is left out, as in the draft itself. Code only, in three steps: the names in
 * the sections, one search for all of them on each connection, and the matcher
 * of the sections (SCE.4) over the tables found, which decides what counts.
 * Nothing is stored. Logs hold ids, counts and times: a name is content.
 */
@Injectable()
export class DraftDocumentTablesService {
  private readonly logger = new Logger(DraftDocumentTablesService.name);
  private readonly limiter = new RateLimiter('semantic-model.draft-document-tables', REQUESTS_PER_MINUTE, 60_000);

  constructor(
    private readonly drafts: ModelDraftsService,
    private readonly sections: ContextSectionsService,
    private readonly catalog: CatalogService,
  ) {}

  async list(draftId: string, { page, pageSize }: DraftDocumentTablesQuery, person: PersonActor): Promise<DraftDocumentTablesPage> {
    await this.checkRateLimit(person.id);
    const { connectionIds } = await this.drafts.get(draftId, person);
    const started = Date.now();
    const collector = new TableNameCollector();
    if (connectionIds.length > 0) await this.eachSection(draftId, (section) => collector.add(section));
    const { names, cut } = collector.result();
    const { tables, partial } = names.length > 0 ? await this.catalog.tablesNamed(connectionIds, names, person) : { tables: [], partial: [] };
    const named = await this.countSections(draftId, tables);
    this.logger.log(
      `Draft ${draftId}: ${named.length} table(s) named in its context, ${names.length} name(s) looked up on ` +
        `${connectionIds.length} connection(s), ${partial.length} not read in full, in ${Date.now() - started} ms`,
    );
    const start = (page - 1) * pageSize;
    return {
      items: named.slice(start, start + pageSize).map(({ table: t, sections }) => ({
        connectionId: t.connectionId,
        connectionName: t.connectionName,
        dbType: t.dbType,
        database: t.database,
        schema: t.schema,
        table: t.name,
        type: t.type,
        sections,
      })),
      total: named.length,
      page,
      pageSize,
      totalPages: totalPagesOf(named.length, pageSize),
      partial,
      namesRead: names.length,
      namesCut: cut,
    };
  }

  /** The tables that some section names, those of most sections first. */
  private async countSections(draftId: string, tables: CatalogTableItem[]): Promise<{ table: CatalogTableItem; sections: number }[]> {
    if (tables.length === 0) return [];
    const namedIn = tablesNamedIn(tables.map(({ database, schema, name }) => ({ sourceKey: null, database, schema, table: name, columns: [] })));
    const counts = new Array<number>(tables.length).fill(0);
    await this.eachSection(draftId, (section) => {
      for (const at of namedIn(section)) counts[at]++;
    });
    const byName = comparatorFor('name');
    return tables
      .map((table, at) => ({ table, sections: counts[at] }))
      .filter(({ sections }) => sections > 0)
      .sort((a, b) => b.sections - a.sections || byName(a.table, b.table));
  }

  /** In the order of the context; other requests run in between. */
  private async eachSection(draftId: string, work: (section: { heading: string | null; text: string }) => void): Promise<void> {
    const pause = pacer();
    for await (const batch of this.sections.ofDraft(draftId)) {
      for (const section of batch) {
        work(section);
        await pause();
      }
    }
  }

  private async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (hit.allowed) return;
    throw new HttpException(
      {
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many requests for the tables in your documents; try again in a minute',
        details: { retryAfterSeconds: hit.retryAfterSeconds },
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
