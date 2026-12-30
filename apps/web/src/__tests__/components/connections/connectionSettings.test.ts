import { describe, expect, it } from 'vitest';
import { editedSettings, optionFieldsOf, type ConnectionSettings, type OptionFields } from '../../../components/connections/connectionSettings';
import type { DataConnection } from '../../../types';

const connection = (changes: Partial<DataConnection>) =>
  ({
    id: 'c-1', name: 'Ventas Monterrey', description: null, dbType: 'postgresql', host: 'db.ventas.example.com', port: 5432, databaseName: 'ventas',
    username: 'maria.lopez', hasCredential: true, useSsl: false, options: null, lastTestedAt: null, lastTestResult: null, lastTestMessage: null,
    createdByUserId: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...changes,
  }) as DataConnection;

/** What the form sends for the connection after these changes. */
const edit = (c: DataConnection, changes: Partial<ConnectionSettings> = {}, fields: Partial<OptionFields> = {}) =>
  editedSettings(
    c,
    { dbType: c.dbType, host: c.host ?? '', port: c.port ?? 5432, databaseName: c.databaseName || '', username: c.username || '', useSsl: c.useSsl ?? false, ...changes },
    { ...optionFieldsOf(c), ...fields },
  );

describe('editedSettings', () => {
  it.each<[string, Partial<DataConnection>]>([
    ['PostgreSQL without options', {}],
    ['PostgreSQL with empty options', { options: {} }],
    ['SQL Server without options', { dbType: 'sqlserver', port: 1433 }],
    ['SQL Server with some options', { dbType: 'sqlserver', options: { encrypt: true } }],
    ['Snowflake without an authentication method', { dbType: 'snowflake', host: 'ventas-mx.snowflakecomputing.com', options: { account: 'ventas-mx' } }],
    ['Databricks with a client id it does not use', { dbType: 'databricks', options: { httpPath: '/sql/1', oauthClientId: 'cliente-1' } }],
    ['Azure Blob without options', { dbType: 'azure_blob' }],
    ['S3 of a data import', {
      dbType: 's3', host: 's3.us-east-1.amazonaws.com', port: 443, databaseName: null,
      options: { bucket: 'ventas-archivos', pathPrefix: 'importaciones/tablas', region: 'us-east-1' },
    }],
    ['an option the form does not show, and an empty one', { options: { application: 'informes', schema: '' } }],
  ])('sends the stored settings of %s when nothing was changed', (_name, changes) => {
    const c = connection(changes);
    expect(edit(c)).toEqual({
      dbType: c.dbType, host: c.host, port: c.port, databaseName: c.databaseName, username: c.username, useSsl: c.useSsl,
      options: c.options ?? undefined,
    });
  });

  it('changes only the option the person changed', () => {
    const c = connection({ dbType: 'sqlserver', options: { application: 'informes' } });
    expect(edit(c, {}, { encrypt: true }).options).toEqual({ application: 'informes', encrypt: true });
  });

  it('removes an option that was emptied, also the last one', () => {
    expect(edit(connection({ options: { schema: 'ventas' } }), {}, { schema: '' }).options).toEqual({});
  });

  it('sends the host that goes with a changed region or account', () => {
    const s3 = connection({ dbType: 's3', host: 's3.us-east-1.amazonaws.com', options: { region: 'us-east-1' } });
    expect(edit(s3, {}, { region: 'us-west-2' })).toMatchObject({ host: 'us-west-2', options: { region: 'us-west-2' } });
    const snowflake = connection({ dbType: 'snowflake', host: 'ventas-mx', options: { account: 'ventas-mx' } });
    expect(edit(snowflake, {}, { account: 'ventas-gt' })).toMatchObject({ host: 'ventas-gt', options: { account: 'ventas-gt' } });
  });

  it('drops the options of the former type', () => {
    const s3 = connection({ dbType: 's3', options: { region: 'us-east-1', bucket: 'ventas-archivos' } });
    expect(edit(s3, { dbType: 'postgresql', host: 'db.ventas.example.com' })).toMatchObject({ dbType: 'postgresql', options: {} });
  });
});
