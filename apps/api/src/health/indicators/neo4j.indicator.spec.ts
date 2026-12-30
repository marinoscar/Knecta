import { Logger } from '@nestjs/common';
import { HealthCheckError } from '@nestjs/terminus';
import { Neo4jHealthIndicator } from './neo4j.indicator';

describe('Neo4jHealthIndicator', () => {
  it('says that it is down without the text of the error (#1443)', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const failing = new Proxy({}, { get: () => () => { throw new Error('no answer from graph.example.com:7687'); } });
    const error = await new Neo4jHealthIndicator(failing as never).isHealthy('neo4j').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HealthCheckError);
    expect((error as HealthCheckError).causes).toMatchObject({ neo4j: { status: 'down', message: 'The graph database did not answer' } });
  });
});
