/**
 * Gate of the model sources specs on a real PostgreSQL (#638). Opt-in: they run
 * with SEMANTIC_SOURCES_IT=1, or with SEMANTIC_AUTHORING_IT=1 (the CI step of
 * the semantic model authoring specs), and skip otherwise.
 *
 *   SEMANTIC_SOURCES_IT=1 npx jest --config ./test/jest.config.js semantic-model-sources -w 1
 *
 * The connection comes from the AUTH_E2E_PG_* variables (default
 * postgres/postgres on 127.0.0.1:5432). The user needs CREATEDB: each spec
 * creates, migrates and drops a database of its own.
 */
import { PrismaClient } from '@prisma/client';
import { pgSettings } from './auth-pg.helper';

export { createFreshDatabase, dropDatabase, migrateDatabase, openClient } from './auth-pg.helper';

export const describeSourcesPg =
  process.env.SEMANTIC_SOURCES_IT === '1' || process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;

export function prismaFor(database: string): PrismaClient {
  const user = encodeURIComponent(pgSettings.user);
  const password = encodeURIComponent(pgSettings.password);
  return new PrismaClient({ datasourceUrl: `postgresql://${user}:${password}@${pgSettings.host}:${pgSettings.port}/${database}` });
}
