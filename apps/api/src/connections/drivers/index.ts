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

/** The engines with schema discovery (a catalog Knecta can read). */
const DISCOVERY_DRIVERS: ReadonlyMap<string, () => DiscoveryDriver> = new Map<string, () => DiscoveryDriver>([
  ['postgresql', () => new PostgreSQLDriver()],
  ['snowflake', () => new SnowflakeDriver()],
  ['s3', () => new S3Driver()],
  ['azure_blob', () => new AzureBlobDriver()],
]);

/** Whether `getDiscoveryDriver` has a driver for this type, without an error to tell apart. */
export function supportsDiscovery(dbType: string): boolean {
  return DISCOVERY_DRIVERS.has(dbType);
}

export function getDiscoveryDriver(dbType: string): DiscoveryDriver {
  const create = DISCOVERY_DRIVERS.get(dbType);
  if (!create) throw new BadRequestException(`Schema discovery not yet implemented for ${dbType}`);
  return create();
}

/** How far one catalog search of the engine reaches; undefined when it has none and its tables are listed schema by schema. */
export function tableSearchReach(dbType: string): DiscoveryDriver['catalogReach'] {
  const driver = DISCOVERY_DRIVERS.get(dbType)?.();
  return driver?.searchTables && driver.catalogReach;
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
  SessionOptions,
  StatementOptions,
  QueryValidationResult,
  WarehouseSession,
} from './driver.interface';
