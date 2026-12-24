/** OD.10 (#578): what kind of failure a warehouse error is. */
import { classifyThrownDryRunError, classifyWarehouseError, isWarehouseTimeout, type WarehouseErrorClass } from '../warehouse-error';
import { validateReadOnly } from '../read-only-sql';

const error = (message: string, code?: string | number) => Object.assign(new Error(message), code === undefined ? {} : { code });

describe('classifyWarehouseError', () => {
  it.each<[string, WarehouseErrorClass]>([
    ['42703', 'sql'],
    ['42P01', 'sql'],
    ['42601', 'sql'],
    ['22012', 'sql'],
    ['42501', 'permission'],
    ['57014', 'timeout'],
    ['08006', 'connection'],
    ['28P01', 'connection'],
    ['28000', 'connection'],
    ['3D000', 'connection'],
    ['57P01', 'connection'],
    ['53300', 'connection'],
    ['53200', 'unavailable'],
    ['40001', 'unavailable'],
    ['55P03', 'unavailable'],
    ['58030', 'unavailable'],
    ['XX000', 'unavailable'],
  ])('reads SQLSTATE %s as %s and keeps the code', (code, expected) => {
    expect(classifyWarehouseError(error('any text', code))).toEqual({ class: expected, engineCode: code });
  });

  it.each(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EPIPE', 'ERR_SSL_WRONG_VERSION_NUMBER'])(
    'reads the network code %s as a lost connection, even with an empty message',
    (code) => {
      expect(classifyWarehouseError(error('', code))).toEqual({ class: 'connection' });
    },
  );

  it.each<[string, WarehouseErrorClass]>([
    ['Connection terminated unexpectedly', 'connection'],
    ['timeout expired', 'connection'],
    ['Client has encountered a connection error and is not queryable', 'connection'],
    ['Unable to perform operation using terminated connection.', 'connection'],
    ['SQL access control error: Insufficient privileges to operate on table', 'permission'],
    ['IO Error: HTTP 403 Forbidden', 'permission'],
    ['Schema discovery not yet implemented for mysql', 'unsupported'],
    ['Query result is temporarily unavailable, try again later', 'unavailable'],
    ['Statement timed out', 'timeout'],
    ['Binder Error: Referenced column connection_id not found', 'sql'],
    ['Catalog Error: Table with name sessions_time_out does not exist', 'sql'],
    ['SQL compilation error: invalid identifier', 'sql'],
    ['something unheard of', 'sql'],
  ])('reads "%s" as %s', (message, expected) => {
    expect(classifyWarehouseError(error(message)).class).toBe(expected);
  });

  it.each([
    'column "connection_error" does not exist',
    "column 'permission denied' does not exist",
    'invalid identifier `timeout`',
    'relation "access denied" does not exist',
    'syntax error near "network error"',
    'column connection_id does not exist',
    'connection_id does not exist',
  ])('does not classify by a name or a value: %s', (message) => {
    expect(classifyWarehouseError(error(message))).toEqual({ class: 'sql' });
  });

  it('keeps a numeric engine code and never a textual one', () => {
    expect(classifyWarehouseError(error('invalid identifier', 904))).toEqual({ class: 'sql', engineCode: '904' });
    expect(classifyWarehouseError(error('nope', 'ER_BAD_FIELD_ERROR'))).toEqual({ class: 'sql' });
  });

  it('reads a read-only violation as read_only', () => {
    let thrown: unknown;
    try {
      validateReadOnly('DELETE FROM t', { dialect: 'postgresql' });
    } catch (e) {
      thrown = e;
    }
    expect(classifyWarehouseError(thrown)).toEqual({ class: 'read_only' });
    expect(classifyThrownDryRunError(thrown)).toEqual({ class: 'read_only' });
  });

  it.each([null, undefined, 'a string', {}])('takes %p for a statement failure', (value) => {
    expect(classifyWarehouseError(value)).toEqual({ class: 'sql' });
  });

  it('never returns the message', () => {
    expect(JSON.stringify(classifyWarehouseError(error('column Lucía does not exist', '42703')))).not.toContain('Lucía');
  });
});

describe('isWarehouseTimeout', () => {
  it.each<[string, string, string | undefined]>([
    ['PostgreSQL', 'canceling statement due to statement timeout', '57014'],
    ['the client of PostgreSQL', 'Query read timeout', undefined],
    ['Snowflake', 'Statement reached its statement or warehouse timeout of 60 second(s) and was canceled.', '000630'],
    ['DuckDB', 'statement timeout', undefined],
    ['the pool', 'Timed out waiting for a warehouse session (limit 5 per connection)', undefined],
    ['a connection that did not open in time', 'timeout expired', undefined],
  ])('recognises the time limit of %s', (_name, message, code) => {
    expect(isWarehouseTimeout(error(message, code))).toBe(true);
  });

  it.each<[string, unknown]>([
    ['a missing column that is called so', error('column "session timeout" does not exist', '42703')],
    ['a permission error', error('permission denied for view v', '42501')],
    ['a lost connection', error('Connection terminated unexpectedly')],
    ['nothing', undefined],
  ])('is false for %s', (_name, value) => {
    expect(isWarehouseTimeout(value)).toBe(false);
  });
});

describe('classifyThrownDryRunError', () => {
  it('reads an unrecognised throw as a connection failure', () => {
    expect(classifyThrownDryRunError(error('boom'))).toEqual({ class: 'connection' });
    expect(classifyThrownDryRunError(error('broken', '42703'))).toEqual({ class: 'connection', engineCode: '42703' });
  });

  it('keeps the other classes', () => {
    expect(classifyThrownDryRunError(error('x', '42501')).class).toBe('permission');
    expect(classifyThrownDryRunError(error('x', '57014')).class).toBe('timeout');
  });
});
