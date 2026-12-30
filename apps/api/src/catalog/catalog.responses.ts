import { z } from 'zod';
import { component, dateTime, deprecated, pageOf, searchPageOf } from '../openapi/response-schema';

const readAt = dateTime().optional().describe('Only with `refresh=true`: when it was read again. Send it as `notBefore` with the pages, searches and resolves that follow, so that none is answered from an older listing.');

const readReason = z.enum(['permission_denied', 'discovery_failed', 'timeout', 'no_warehouse', 'unity_catalog_required']);

const databaseEntry = z.object({
  name: z.string(),
  default: z.literal(true).optional().describe('Only on the database saved on the connection.'),
});

const schemaEntry = z.object({
  name: z.string(),
  tableCount: z.number().nullable(),
  reason: readReason.optional(),
});

/** One level of a connection. One object for both levels, so that it has the fields of a paged list. */
export const CatalogTreeSchema = component(
  'CatalogTree',
  z.object({
    ...pageOf(
      z.object({ ...databaseEntry.shape, tableCount: schemaEntry.shape.tableCount.optional(), reason: schemaEntry.shape.reason }),
    ),
    listing: z.union([
      z.object({ status: z.literal('complete') }),
      z.object({ status: z.literal('saved_only'), reason: readReason }),
    ]).optional().describe('Databases only. `saved_only`: they could not be listed, for the reason given, and `items` holds the saved one alone.'),
    database: z.string().optional().describe('Schemas only: the database they are in.'),
    readAt,
    databases: deprecated(z.array(databaseEntry).optional(), 'Use `items`.'),
    schemas: deprecated(z.array(schemaEntry).optional(), 'Use `items`.'),
  }).describe(
    'The databases of a connection, or the schemas of one database, in name order. A schema has `tableCount`, null with the reason when it could not be counted (in time, or without a running warehouse).',
  ),
);

export const CatalogConnectionItemSchema = component(
  'CatalogConnectionItem',
  z.object({
    id: z.string(),
    name: z.string(),
    dbType: z.string(),
    kind: z.enum(['warehouse', 'files']),
    databaseName: z.string().nullable(),
    capabilities: z.object({
      discovery: z.boolean(),
    }),
    lastTestedAt: dateTime().nullable(),
    tableCountEstimate: z.number().optional().describe('Only when all its tables were counted and that is in memory: this route reads no data source.'),
  }),
);

export const CatalogTableItemSchema = component(
  'CatalogTableItem',
  z.object({
    connectionId: z.string(),
    connectionName: z.string(),
    dbType: z.string(),
    database: z.string(),
    schema: z.string(),
    name: z.string(),
    type: z.enum(['files', 'table', 'view']),
    rowCountEstimate: z.number().optional(),
    columnCount: z.number().optional(),
    comment: z.string().optional(),
  }),
);

export const CatalogPartialSchema = component(
  'CatalogPartial',
  z.object({
    connectionId: z.string(),
    reason: z.enum([...readReason.options, 'too_many_matches']),
  }).describe('A connection whose tables are missing, or some of them. `too_many_matches`: more match than the data source gives, or than can be sorted by rows.'),
);

export const CatalogTablesPageSchema = component(
  'CatalogTablesPage',
  z.object({
    ...searchPageOf(CatalogTableItemSchema),
    partial: z.array(CatalogPartialSchema),
    scope: z.array(z.object({
      connectionId: z.string(),
      searched: z.enum(['account', 'database', 'saved_database']),
    })).describe('What was searched on each connection: every database its login can read, the database named in the request, or only the one saved on the connection.'),
    readAt,
  }),
);

export const CatalogTableRefSchema = component(
  'CatalogTableRef',
  z.object({
    connectionId: z.string(),
    database: z.string(),
    schema: z.string(),
    table: z.string(),
    type: z.enum(['files', 'table', 'view']),
    rowCountEstimate: z.number().optional(),
    columnCount: z.number().optional(),
  }).describe('A table reference, with what a selection shows of it.'),
);

export const ResolvedTablesSchema = component(
  'ResolvedTables',
  z.object({
    items: z.array(CatalogTableRefSchema),
    total: z.number(),
    partial: z.array(CatalogPartialSchema),
  }),
);
