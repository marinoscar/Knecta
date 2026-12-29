/**
 * What the component checks over the hard schema share (SCE.2, #1336): the
 * throwaway database, the schema, a discovery service over it and the profiles
 * of generation. No chat model is called.
 *
 * Opt-in: the checks run only when SEMANTIC_CHECKS_IT_DATABASE names a
 * throwaway database on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. Each spec loads and drops a schema of its
 * own.
 *   SEMANTIC_CHECKS_IT_DATABASE=sce_checks POSTGRES_HOST=127.0.0.1 \
 *     npx jest --config ./test/jest.config.js semantic-context-checks
 */
import { randomBytes } from 'crypto';
import { Client } from 'pg';
import { DiscoveryService } from '../../src/discovery/discovery.service';
import { encrypt, getEncryptionKey } from '../../src/common/utils/encryption.util';
import { semanticModelSettingsSchema, DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../src/common/schemas/settings.schema';
import { profileTable, TableProfile } from '../../src/semantic-models/agent/profile/table-profile';
import { dropHardSchema, loadHardSchema } from '../fixtures/semantic-hard/load';

export const database = process.env.SEMANTIC_CHECKS_IT_DATABASE;
export const describeIfDb = database ? describe : describe.skip;

export const CONNECTION_ID = 'conn-semantic-checks';

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

/** The profile settings of a generation run with the default system settings. */
export function profileSettings() {
  const { profiling } = semanticModelSettingsSchema.parse({});
  return { sampleRows: profiling.sampleRows, maxSampleValues: profiling.maxSampleValues, denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS };
}

export interface HardSchema {
  schema: string;
  client: Client;
  discovery: DiscoveryService;
  /** Table names, in name order. */
  tables: string[];
  profile(table: string): Promise<TableProfile>;
  close(): Promise<void>;
}

export async function openHardSchema(schema: string): Promise<HardSchema> {
  if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
  const client = new Client({ ...pg, database });
  await client.connect();
  await loadHardSchema(client, schema);
  const connection = {
    id: CONNECTION_ID, dbType: 'postgresql', host: pg.host, port: pg.port, databaseName: database,
    username: pg.user, encryptedCredential: encrypt(pg.password, getEncryptionKey()), useSsl: false, options: null,
  };
  const discovery = new DiscoveryService({ dataConnection: { findUnique: async () => connection } } as any);
  const listed = (await discovery.listTables(CONNECTION_ID, database!, schema)).data;
  const estimates = new Map(listed.map((t) => [t.name, t.rowCountEstimate ?? null]));
  const foreignKeys = (await discovery.getForeignKeys(CONNECTION_ID, database!, schema)).data;
  return {
    schema,
    client,
    discovery,
    tables: listed.map((t) => t.name).sort(),
    profile: (table) =>
      profileTable(discovery, {
        connectionId: CONNECTION_ID,
        databaseName: database!,
        tableFQN: `${schema}.${table}`,
        foreignKeys,
        rowCountEstimate: estimates.get(table) ?? null,
        settings: profileSettings(),
      }),
    close: async () => {
      await dropHardSchema(client, schema);
      await client.end();
    },
  };
}
