/**
 * Gate of the access control specs on a real PostgreSQL (epic #1372). Opt-in:
 * the specs `test/access-*.pg.integration.spec.ts` run with ACCESS_CONTROL_IT=1
 * and skip otherwise.
 *
 *   ACCESS_CONTROL_IT=1 npx jest --config ./test/jest.config.js 'access-.*\.pg' -w 1
 *
 * The connection comes from the AUTH_E2E_PG_* variables (default
 * postgres/postgres on 127.0.0.1:5432). The user needs CREATEDB: each spec
 * creates, migrates and drops a database of its own.
 */
export { createFreshDatabase, dropDatabase, migrateDatabase, openClient } from './auth-pg.helper';

export const describeAccessPg = process.env.ACCESS_CONTROL_IT === '1' ? describe : describe.skip;
