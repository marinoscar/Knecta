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
import type { PrismaService } from '../../src/prisma/prisma.service';
import type { GraphCountReader, GraphCountResult } from '../../src/ontologies/doctor/graph-count-reader.service';

export {
  bootRealApp,
  createFreshDatabase,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
} from './auth-pg.helper';

export const doctorPgEnabled = process.env.ONTOLOGY_DOCTOR_IT === '1';

/** `describe` when the opt-in switch is on, `describe.skip` otherwise. */
export const describeDoctorPg = doctorPgEnabled ? describe : describe.skip;

/**
 * A graph that always matches PostgreSQL, in place of the Neo4j these specs do
 * not have: the check-up's graph check then has nothing to say, and a spec sees
 * only what it is about. `bootRealApp` puts it in the application by default;
 * a spec about the graph itself boots with `graphCounts: 'neo4j'`.
 */
export function graphCountsOfPostgres(prisma: PrismaService): Pick<GraphCountReader, 'read'> {
  return {
    async read(ontologyId, { signal } = {}): Promise<GraphCountResult> {
      signal?.throwIfAborted();
      // Loaded late: the modules of src read the environment when they are loaded
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { expectedPhysicalCounts } = require('../../src/ontologies/doctor/checks/graph-checks');
      const { semanticModel } = await prisma.ontology.findUniqueOrThrow({
        where: { id: ontologyId },
        select: { semanticModel: { select: { model: true } } },
      });
      return {
        reachable: true,
        physical: expectedPhysicalCounts(semanticModel.model) ?? {},
        business: {
          Concept: await prisma.ontologyConcept.count({ where: { ontologyId } }),
          ConceptRelationship: await prisma.ontologyConceptRelationship.count({ where: { ontologyId } }),
        },
      };
    },
  };
}
