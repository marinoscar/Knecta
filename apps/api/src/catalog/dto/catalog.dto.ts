import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { MAX_HISTORY_DAYS, MIN_HISTORY_DAYS } from '../../connections/query-history/query-history.dto';

/** Connections in one search. */
export const CATALOG_MAX_CONNECTIONS = 20;
export const CATALOG_PAGE_SIZE = 50;
export const CATALOG_MAX_PAGE_SIZE = 100;

/** What a table is: a table or a view of a database, or Parquet files of a data lake. */
export const CATALOG_TABLE_TYPES = ['table', 'view', 'files'] as const;
export type CatalogTableType = (typeof CATALOG_TABLE_TYPES)[number];

/** Text a person typed; empty is the same as none. */
const searchText = z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(200).optional());

/** A name of the catalog, kept exactly as given (it may hold dots, spaces and quotes); empty is the same as none. */
const optionalName = z.preprocess((v) => (v === '' ? undefined : v), z.string().max(500).optional());
const name = z.string().min(1).max(500);

const refresh = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

/** The `readAt` of an earlier answer: what the server read before it is read again. */
const notBefore = z.string().datetime({ offset: true }).optional();

const paging = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(CATALOG_MAX_PAGE_SIZE).default(CATALOG_PAGE_SIZE),
};

/** The parameter repeated: one value arrives as a string, several as an array. Repeats of one id count once. */
const connectionIds = z.preprocess(
  (v) => (v === undefined ? [] : [...new Set((Array.isArray(v) ? v : [v]).map((x) => (typeof x === 'string' ? x.toLowerCase() : x)))]),
  z
    .array(z.string().uuid())
    .min(1, 'Name at least one connection')
    .max(CATALOG_MAX_CONNECTIONS, `Name at most ${CATALOG_MAX_CONNECTIONS} connections`),
);

const filterFields = {
  connectionIds,
  database: optionalName,
  schema: optionalName,
  /** Text in the name of the table, its schema or its database, without letter case. */
  q: searchText,
  type: z.enum(CATALOG_TABLE_TYPES).optional(),
};

const isBounded = (f: { q?: string; database?: string; schema?: string }) => !!(f.q || f.database || f.schema);
const UNBOUNDED = { message: 'Give a search text, a database or a schema', path: ['q'] };

export const catalogConnectionsQuerySchema = z.object({
  q: searchText,
  kind: z.enum(['warehouse', 'files']).optional(),
});

export const catalogTreeQuerySchema = z.object({ database: optionalName, q: searchText, ...paging, refresh, notBefore });

export const catalogTablesQuerySchema = z
  .object({
    ...filterFields,
    /** `name` ascending; `rows` descending, unknown last, then by name. */
    sort: z.enum(['name', 'rows']).default('name'),
    ...paging,
    refresh,
    notBefore,
  })
  .refine(isBounded, UNBOUNDED);

export const resolveTablesSchema = z.object({ filter: z.object(filterFields).strict().refine(isBounded, UNBOUNDED) }).strict();

/** In the query, not in the body: the version before this one refuses a body with a field it does not know. */
export const resolveTablesQuerySchema = z.object({ notBefore });

export const catalogColumnsQuerySchema = z.object({ connectionId: z.string().uuid(), database: name, schema: name, table: name });

/** `GET /api/catalog/usage` (#1349); without `days` those of the connection. */
export const catalogUsageQuerySchema = z.object({
  connectionId: z.string().uuid(),
  days: z.coerce.number().int().min(MIN_HISTORY_DAYS).max(MAX_HISTORY_DAYS).optional(),
});

export type CatalogConnectionsQuery = z.infer<typeof catalogConnectionsQuerySchema>;
export type CatalogTreeQuery = z.infer<typeof catalogTreeQuerySchema>;
export type CatalogTablesQuery = z.infer<typeof catalogTablesQuerySchema>;
export type CatalogTableFilter = z.infer<typeof resolveTablesSchema>['filter'];
export type CatalogColumnsQuery = z.infer<typeof catalogColumnsQuerySchema>;

export class CatalogUsageQueryDto extends createZodDto(catalogUsageQuerySchema) {}
export class CatalogConnectionsQueryDto extends createZodDto(catalogConnectionsQuerySchema) {}
export class CatalogTreeQueryDto extends createZodDto(catalogTreeQuerySchema) {}
export class CatalogTablesQueryDto extends createZodDto(catalogTablesQuerySchema) {}
export class ResolveTablesDto extends createZodDto(resolveTablesSchema) {}
export class ResolveTablesQueryDto extends createZodDto(resolveTablesQuerySchema) {}
export class CatalogColumnsQueryDto extends createZodDto(catalogColumnsQuerySchema) {}
