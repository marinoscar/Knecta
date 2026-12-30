import type { DataConnection, DatabaseType } from '../../types';

/** The fields of the form that are kept in a connection's `options`. */
export interface OptionFields {
  httpPath: string;
  account: string;
  warehouse: string;
  role: string;
  schema: string;
  instanceName: string;
  encrypt: boolean;
  trustServerCertificate: boolean;
  region: string;
  bucket: string;
  pathPrefix: string;
  endpointUrl: string;
  containerName: string;
  /** Azure Blob */
  authMethod: 'key' | 'sas';
  snowflakeAuthMethod: 'password' | 'key_pair';
  databricksAuthMethod: 'token' | 'oauth_m2m';
  oauthClientId: string;
}

type Options = Record<string, unknown>;

const storedOptions = (connection: DataConnection): Options | undefined => connection.options ?? undefined;

/** What the form shows for the stored options of a connection, with a default for each one it does not have. */
export function optionFieldsOf(connection: DataConnection): OptionFields {
  const opts = storedOptions(connection) ?? {};
  const text = (key: string) => (opts[key] as string) || '';
  const authMethodOf = <T extends string>(type: DatabaseType, fallback: T): T =>
    connection.dbType === type ? (opts.authMethod as T) || fallback : fallback;
  return {
    httpPath: text('httpPath'),
    account: text('account'),
    warehouse: text('warehouse'),
    role: text('role'),
    schema: text('schema'),
    instanceName: text('instanceName'),
    encrypt: (opts.encrypt as boolean) || false,
    trustServerCertificate: (opts.trustServerCertificate as boolean) ?? true,
    region: text('region'),
    bucket: text('bucket'),
    pathPrefix: text('pathPrefix'),
    endpointUrl: text('endpointUrl'),
    containerName: text('containerName'),
    authMethod: authMethodOf<OptionFields['authMethod']>('azure_blob', 'key'),
    snowflakeAuthMethod: authMethodOf<OptionFields['snowflakeAuthMethod']>('snowflake', 'password'),
    databricksAuthMethod: authMethodOf<OptionFields['databricksAuthMethod']>('databricks', 'token'),
    oauthClientId: text('oauthClientId'),
  };
}

/** The options of a connection of this type, from the fields of the form. */
export function buildOptions(dbType: DatabaseType, f: OptionFields): Options | undefined {
  const opts: Options = {};

  switch (dbType) {
    case 'databricks':
      opts.authMethod = f.databricksAuthMethod;
      if (f.httpPath) opts.httpPath = f.httpPath;
      if (f.databricksAuthMethod === 'oauth_m2m' && f.oauthClientId) opts.oauthClientId = f.oauthClientId;
      break;
    case 'snowflake':
      opts.authMethod = f.snowflakeAuthMethod;
      if (f.account) opts.account = f.account;
      if (f.warehouse) opts.warehouse = f.warehouse;
      if (f.role) opts.role = f.role;
      if (f.schema) opts.schema = f.schema;
      break;
    case 'sqlserver':
      if (f.instanceName) opts.instanceName = f.instanceName;
      opts.encrypt = f.encrypt;
      opts.trustServerCertificate = f.trustServerCertificate;
      break;
    case 'postgresql':
    case 'mysql':
      if (f.schema) opts.schema = f.schema;
      break;
    case 's3':
      if (f.region) opts.region = f.region;
      if (f.bucket) opts.bucket = f.bucket;
      if (f.pathPrefix) opts.pathPrefix = f.pathPrefix;
      if (f.endpointUrl) opts.endpointUrl = f.endpointUrl;
      break;
    case 'azure_blob':
      if (f.containerName) opts.containerName = f.containerName;
      if (f.pathPrefix) opts.pathPrefix = f.pathPrefix;
      opts.authMethod = f.authMethod;
      break;
  }

  return Object.keys(opts).length > 0 ? opts : undefined;
}

/** The host to send. S3 has a region and Snowflake an account in its place; the API needs a host for every type. */
export function hostOf(dbType: DatabaseType, host: string, f: OptionFields): string {
  return (dbType === 's3' ? f.region : dbType === 'snowflake' ? f.account || 'snowflake' : host).trim();
}

export interface ConnectionSettings {
  dbType: DatabaseType;
  host: string;
  port: number;
  databaseName: string;
  username: string;
  useSsl: boolean;
}

/** The settings of a new connection. An empty field is left out. */
export function newSettings(now: ConnectionSettings, fields: OptionFields) {
  return {
    dbType: now.dbType,
    host: hostOf(now.dbType, now.host, fields),
    port: now.port,
    databaseName: now.databaseName.trim() || undefined,
    username: now.username.trim() || undefined,
    useSsl: now.useSsl,
    options: buildOptions(now.dbType, fields),
  };
}

/**
 * The settings of an edited connection. One the person did not touch is sent
 * as it is stored, not as the form shows it: a default of the form, or a
 * region sent as the host, would be a change the person did not make. An
 * emptied field is `null`, which clears it.
 */
export function editedSettings(connection: DataConnection, now: ConnectionSettings, fields: OptionFields) {
  const sameType = now.dbType === connection.dbType;
  const shownFields = optionFieldsOf(connection);
  const host = hostOf(now.dbType, now.host, fields);
  const sameText = (value: string, stored: string | null | undefined) => value.trim() === (stored ?? '').trim();

  return {
    dbType: now.dbType,
    host: sameType && host === hostOf(connection.dbType, connection.host ?? '', shownFields) ? connection.host : host,
    port: now.port,
    databaseName: sameText(now.databaseName, connection.databaseName) ? connection.databaseName : now.databaseName.trim() || null,
    username: sameText(now.username, connection.username) ? connection.username : now.username.trim() || null,
    useSsl: now.useSsl,
    options: sameType ? editedOptions(connection, fields, shownFields) : (buildOptions(now.dbType, fields) ?? {}),
  };
}

/** The stored options with the changes of the person laid over them. */
function editedOptions(connection: DataConnection, fields: OptionFields, shownFields: OptionFields): Options | undefined {
  const stored = storedOptions(connection);
  const shown = buildOptions(connection.dbType, shownFields) ?? {};
  const now = buildOptions(connection.dbType, fields) ?? {};
  const result: Options = { ...stored };
  for (const key of new Set([...Object.keys(shown), ...Object.keys(now)])) {
    if (shown[key] === now[key]) continue;
    if (key in now) result[key] = now[key];
    else delete result[key];
  }
  return stored || Object.keys(result).length > 0 ? result : undefined;
}
