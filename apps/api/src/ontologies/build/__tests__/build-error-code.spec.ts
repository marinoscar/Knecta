import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Neo4jError } from 'neo4j-driver';
import { BUILD_ERROR_CODES, buildErrorCode, errorClass, isBuildStepCode } from '../build-error-code';

const SECRET = 'Incorrect API key sk-secret';
const withFields = (fields: object, name?: string) => {
  const error = Object.assign(new Error(SECRET), fields);
  if (name) error.name = name;
  return error;
};
const neo = (code: string) => new Neo4jError(SECRET, code, '50N42', 'general processing exception');

describe('buildErrorCode', () => {
  it.each([
    ['Neo.TransientError.General.MemoryPoolOutOfMemoryError', 'graph_out_of_memory'],
    ['Neo.DatabaseError.General.OutOfMemoryError', 'graph_out_of_memory'],
    ['Neo.TransientError.General.TransactionMemoryLimit', 'graph_out_of_memory'],
    ['ServiceUnavailable', 'graph_unavailable'],
    ['SessionExpired', 'graph_unavailable'],
    ['Neo.TransientError.General.DatabaseUnavailable', 'graph_unavailable'],
    ['Neo.ClientError.Security.Unauthorized', 'graph_unavailable'],
    ['Neo.ClientError.Transaction.TransactionTimedOut', 'timeout'],
    ['Neo.ClientError.Statement.SyntaxError', 'internal'],
  ])('neo4j %s: %s, also in an embedding step', (code, expected) => {
    expect(buildErrorCode(neo(code), 'load_graph')).toBe(expected);
    expect(buildErrorCode(neo(code), 'embed_graph')).toBe(expected);
  });

  it('maps the embedding client by HTTP status, class and step', () => {
    for (const status of [401, 429, 500]) expect(buildErrorCode(withFields({ status }), 'embed_graph')).toBe('embedding_failed');
    expect(buildErrorCode(withFields({ status: 429 }))).toBe('embedding_failed');
    expect(buildErrorCode(withFields({ code: 'ECONNREFUSED' }), 'embed_concepts')).toBe('embedding_failed');
    expect(buildErrorCode(new BadRequestException(SECRET), 'embed_graph')).toBe('embedding_failed');
    expect(buildErrorCode(new Error(SECRET), 'embed_concepts')).toBe('embedding_failed');
  });

  it('maps timeouts', () => {
    expect(buildErrorCode(withFields({}, 'TimeoutError'), 'embed_graph')).toBe('timeout');
    expect(buildErrorCode(withFields({ code: 'ETIMEDOUT' }))).toBe('timeout');
    expect(buildErrorCode(withFields({ code: 'UND_ERR_HEADERS_TIMEOUT' }), 'embed_graph')).toBe('timeout');
    expect(buildErrorCode(withFields({ status: 504 }), 'embed_graph')).toBe('timeout');
    const prisma = (code: string) => new Prisma.PrismaClientKnownRequestError(SECRET, { code, clientVersion: 'x' });
    expect(buildErrorCode(prisma('P2028'), 'seed_concepts')).toBe('timeout');
    expect(buildErrorCode(prisma('P2002'), 'seed_concepts')).toBe('internal');
  });

  it('maps a refused model, an abort and anything else', () => {
    expect(buildErrorCode(new BadRequestException(SECRET), 'seed_concepts')).toBe('invalid_model');
    expect(buildErrorCode(new UnprocessableEntityException(SECRET), 'seed_concepts')).toBe('invalid_model');
    expect(buildErrorCode(withFields({}, 'AbortError'), 'embed_graph')).toBe('interrupted');
    for (const error of [new TypeError(SECRET), SECRET, null, undefined, 7]) {
      expect(buildErrorCode(error, 'load_graph')).toBe('internal');
    }
  });

  it('looks at the causes, also circular ones', () => {
    const wrapped = new Error('x', { cause: neo('Neo.TransientError.General.MemoryPoolOutOfMemoryError') });
    expect(buildErrorCode(wrapped, 'project_concepts')).toBe('graph_out_of_memory');
    const loop: any = new Error('x');
    loop.cause = loop;
    expect(buildErrorCode(loop)).toBe('internal');
  });

  it('knows its codes and names an error by class only', () => {
    expect(BUILD_ERROR_CODES.every(isBuildStepCode)).toBe(true);
    expect(isBuildStepCode('no_datasets')).toBe(true);
    expect(isBuildStepCode(SECRET)).toBe(false);
    expect(errorClass(new TypeError(SECRET))).toBe('TypeError');
    expect(errorClass(SECRET)).toBe('string');
  });
});
