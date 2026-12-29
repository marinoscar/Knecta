import { BadRequestException } from '@nestjs/common';
import { DatabaseDriver, DiscoveryDriver } from './driver.interface';
import { PostgreSQLDriver } from './postgresql.driver';
import { MySQLDriver } from './mysql.driver';
import { SQLServerDriver } from './sqlserver.driver';
import { DatabricksDriver } from './databricks.driver';
import { SnowflakeDriver } from './snowflake.driver';
import { S3Driver } from './s3.driver';
import { AzureBlobDriver } from './azure-blob.driver';

export function getDriver(dbType: string): DatabaseDriver {
  switch (dbType) {
    case 'postgresql':
      return new PostgreSQLDriver();
    case 'mysql':
      return new MySQLDriver();
    case 'sqlserver':
      return new SQLServerDriver();
    case 'databricks':
      return new DatabricksDriver();
    case 'snowflake':
      return new SnowflakeDriver();
    case 's3':
      return new S3Driver();
    case 'azure_blob':
      return new AzureBlobDriver();
    default:
      throw new BadRequestException(`Unsupported database type: ${dbType}`);
  }
}

/**
 * Engines whose discovery driver is complete and not offered: it was never run
 * on a real account. For everyone else they have a connection test only. To
 * offer one, take it out of this set: this is the only switch, and the web
 * reads it as `capabilities.discovery`.
 */
const NOT_OFFERED: ReadonlySet<string> = new Set(['databricks']);

/** The engines with a discovery driver (a catalog Knecta can read). */
const DISCOVERY_DRIVERS: ReadonlyMap<string, () => DiscoveryDriver> = new Map<string, () => DiscoveryDriver>([
  ['postgresql', () => new PostgreSQLDriver()],
  ['snowflake', () => new SnowflakeDriver()],
  ['databricks', () => new DatabricksDriver()],
  ['s3', () => new S3Driver()],
  ['azure_blob', () => new AzureBlobDriver()],
]);

const discoveryDriver = (dbType: string): (() => DiscoveryDriver) | undefined =>
  NOT_OFFERED.has(dbType) ? undefined : DISCOVERY_DRIVERS.get(dbType);

/** Whether `getDiscoveryDriver` has a driver for this type, without an error to tell apart. */
export function supportsDiscovery(dbType: string): boolean {
  return discoveryDriver(dbType) !== undefined;
}

export function getDiscoveryDriver(dbType: string): DiscoveryDriver {
  const create = discoveryDriver(dbType);
  if (!create) throw new BadRequestException(`Schema discovery not yet implemented for ${dbType}`);
  return create();
}

/** How far one catalog search of the engine reaches; undefined when it has none and its tables are listed schema by schema. */
export function tableSearchReach(dbType: string): DiscoveryDriver['catalogReach'] {
  const driver = discoveryDriver(dbType)?.();
  return driver?.searchTables && driver.catalogReach;
}

/** Whether Knecta can read what people queried on this type (#1349). */
export function supportsQueryHistory(dbType: string): boolean {
  return discoveryDriver(dbType)?.().readQueryHistory !== undefined;
}

export {
  DatabaseDriver,
  DiscoveryDriver,
  ConnectionParams,
  ConnectionTestResult,
  DatabaseInfo,
  SchemaInfo,
  TableInfo,
  TableSearch,
  TableSearchResult,
  SchemaTableCounts,
  ViewDefinition,
  ViewDefinitionsResult,
  ColumnInfo,
  TableAccess,
  TableColumn,
  ForeignKeyInfo,
  SampleDataResult,
  ColumnStatsResult,
  ColumnValueOverlapResult,
  QueryResult,
  QueryColumn,
  QueryHistoryAccess,
  QueryHistoryCount,
  QueryHistoryOptions,
  QueryHistoryRequest,
  QueryHistoryStatement,
  QueryHistoryWindow,
  SessionOptions,
  StatementOptions,
  QueryValidationResult,
  WarehouseSession,
} from './driver.interface';
