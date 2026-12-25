import { z } from 'zod';
import { component, dateTime } from '../openapi/response-schema';

export const CatalogDatabasesSchema = component(
  'CatalogDatabases',
  z.object({
    databases: z.array(z.object({
      name: z.string(),
      default: z.literal(true).optional().describe('Only on the database saved on the connection.'),
    })).describe('In name order.'),
    listing: z.union([
      z.object({ status: z.literal('complete') }),
      z.object({
        status: z.literal('saved_only'),
        reason: z.enum(['permission_denied', 'discovery_failed', 'timeout']),
      }),
    ]).describe('`saved_only`: the databases could not be listed, for the reason given, and `databases` holds the saved one alone.'),
  }),
);

export const CatalogSchemasSchema = component(
  'CatalogSchemas',
  z.object({
    database: z.string(),
    schemas: z.array(z.object({
      name: z.string(),
      tableCount: z.number().nullable(),
      reason: z.enum(['permission_denied', 'discovery_failed', 'timeout']).optional(),
    })).describe('`tableCount` is null, with the reason, when the schema could not be listed (in time).'),
  }),
);

export const CatalogTreeSchema = component(
  'CatalogTree',
  z.union([CatalogDatabasesSchema, CatalogSchemasSchema]),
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
    tableCountEstimate: z.number().optional().describe('Only when every listing of the connection is in memory: this route reads no data source.'),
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
    reason: z.enum(['permission_denied', 'discovery_failed', 'timeout']),
  }).describe('A connection whose tables are missing, or some of them.'),
);

export const CatalogTablesPageSchema = component(
  'CatalogTablesPage',
  z.object({
    items: z.array(CatalogTableItemSchema),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
    partial: z.array(CatalogPartialSchema),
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
