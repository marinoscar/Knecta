import { z } from 'zod';
import { ItemAccessSchema } from '../access/access.responses';
import { component, dateTime, openObject, pageOf } from '../openapi/response-schema';

const OWNER_SETTING = 'Only with access level `owner`; for the connection of a data import, administrators only.';

export const ConnectionSchema = component(
  'Connection',
  z.object({
    access: ItemAccessSchema,
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    dbType: z.enum(['databricks', 'postgresql', 'mysql', 'sqlserver', 'snowflake', 's3', 'azure_blob']),
    host: z.string().optional().describe(OWNER_SETTING),
    port: z.number().optional().describe(OWNER_SETTING),
    databaseName: z.string().nullable(),
    username: z.string().nullable().optional().describe(OWNER_SETTING),
    hasCredential: z.boolean().optional().describe('Only with access level `owner`.'),
    useSsl: z.boolean().optional().describe(OWNER_SETTING),
    options: openObject('Options of the database type, such as the Snowflake account or the storage bucket. Never a secret. ' + OWNER_SETTING).nullable().optional(),
    capabilities: z.object({
      discovery: z.boolean(),
    }),
    lastTestedAt: dateTime().nullable().optional().describe('Only with access level `owner`.'),
    lastTestResult: z.boolean().nullable().optional().describe('Only with access level `owner`.'),
    lastTestMessage: z.string().nullable().optional().describe(OWNER_SETTING),
    createdAt: dateTime().optional().describe('Only with access level `owner`.'),
    updatedAt: dateTime().optional().describe('Only with access level `owner`.'),
    createdByUserId: z.string().nullable().optional().describe('Only with access level `owner`.'),
  }),
);

export const ConnectionPageSchema = component(
  'ConnectionPage',
  z.object({
    ...pageOf(ConnectionSchema),
    canCreate: z.boolean().describe('Whether you can create a connection now.'),
  }),
);

export const ConnectionTestResultSchema = component(
  'ConnectionTestResult',
  z.object({
    success: z.boolean(),
    message: z.string(),
    latencyMs: z.number(),
    database: z.string().optional().describe('The database a successful test opened, when the driver tells (PostgreSQL).'),
  }),
);

export const DatabaseInfoSchema = component(
  'DatabaseInfo',
  z.object({
    name: z.string(),
    catalog: z.string().optional(),
  }),
);

export const SchemaInfoSchema = component(
  'SchemaInfo',
  z.object({
    name: z.string(),
    database: z.string(),
  }),
);

export const TableInfoSchema = component(
  'TableInfo',
  z.object({
    name: z.string(),
    schema: z.string(),
    database: z.string(),
    type: z.enum(['TABLE', 'VIEW']),
    rowCountEstimate: z.number().optional(),
    columnCount: z.number().optional().describe("Absent when the engine's table listing does not give it."),
    comment: z.string().optional().describe('The catalog comment; absent when there is none or the listing does not give it.'),
  }),
);

export const ColumnInfoSchema = component(
  'ColumnInfo',
  z.object({
    name: z.string(),
    dataType: z.string(),
    nativeType: z.string(),
    isNullable: z.boolean(),
    isPrimaryKey: z.boolean(),
    isKeyEnforced: z.literal(false).optional().describe('Only on a primary key the engine records and does not enforce: its values can repeat.'),
    defaultValue: z.string().optional(),
    maxLength: z.number().optional(),
    numericPrecision: z.number().optional(),
    numericScale: z.number().optional(),
    comment: z.string().optional(),
  }),
);
