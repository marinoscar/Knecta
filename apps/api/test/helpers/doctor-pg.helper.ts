/**
 * Gate and database helpers of the Ontology Doctor specs on a real PostgreSQL
 * (epic #565). Opt-in: they run only with ONTOLOGY_DOCTOR_IT=1 and skip
 * otherwise, so the normal suite needs no database.
 *
 *   ONTOLOGY_DOCTOR_IT=1 npx jest --config ./test/jest.config.js ontology-doctor -w 1
 *
 * The connection comes from the AUTH_E2E_PG_* variables (default
 * postgres/postgres on 127.0.0.1:5432). The user needs CREATEDB: each spec
 * creates, migrates and drops a database of its own.
 */
export {
  createFreshDatabase,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
} from './auth-pg.helper';

export const doctorPgEnabled = process.env.ONTOLOGY_DOCTOR_IT === '1';

/** `describe` when the opt-in switch is on, `describe.skip` otherwise. */
export const describeDoctorPg = doctorPgEnabled ? describe : describe.skip;
