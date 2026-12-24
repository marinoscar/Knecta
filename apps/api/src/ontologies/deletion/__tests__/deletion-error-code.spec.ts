import { Prisma } from '@prisma/client';
import neo4j from 'neo4j-driver';
import { classifyDeletionError } from '../deletion-error-code';

const known = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('secreto', { code, clientVersion: 'test', meta });
const graph = (code: string) => new neo4j.Neo4jError('secreto', code as any, '', '');

describe('classifyDeletionError', () => {
  it.each([
    ['a graph that is down', graph('ServiceUnavailable'), 'graph_unavailable', true],
    ['a graph session that ended', graph('SessionExpired'), 'graph_unavailable', true],
    ['a graph deadlock', graph('Neo.TransientError.Transaction.DeadlockDetected'), 'graph_unavailable', true],
    ['a graph connection not got in time', graph('N/A'), 'graph_unavailable', true],
    ['a wrong graph statement', graph('Neo.ClientError.Statement.SyntaxError'), 'graph_unavailable', false],
    ['a database that cannot be reached', new Prisma.PrismaClientInitializationError('secreto', 'test', 'P1001'), 'database_error', true],
    ['a closed database connection', known('P1017'), 'database_error', true],
    ['a database deadlock', known('P2034'), 'database_error', true],
    ['a deadlock of a raw statement', known('P2010', { code: '40P01' }), 'database_error', true],
    ['a failed raw statement', known('P2010', { code: '42P01' }), 'database_error', false],
    ['a violated constraint', known('P2003'), 'database_error', false],
    ['a program error', new TypeError('secreto'), 'internal', false],
    ['something that is no error', 'secreto', 'internal', false],
  ] as const)('%s', (_name, error, code, transient) => {
    expect(classifyDeletionError(error)).toEqual({ code, transient });
  });

  it('reads the cause of a wrapped error', () => {
    expect(classifyDeletionError(new Error('x', { cause: graph('ServiceUnavailable') }))).toEqual({ code: 'graph_unavailable', transient: true });
  });
});
