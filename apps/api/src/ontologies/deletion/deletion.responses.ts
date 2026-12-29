import { z } from 'zod';
import { HiddenSemanticModelSchema } from '../../access/access.responses';
import { component, dateTime } from '../../openapi/response-schema';

export const OntologyDeletionStepSchema = component(
  'OntologyDeletionStep',
  z.object({
    key: z.enum(['take_out_of_use', 'delete_graph', 'delete_glossary', 'delete_chats', 'delete_rest']),
    state: z.enum(['failed', 'running', 'waiting', 'done']),
    done: z.number().describe('Items deleted.'),
    total: z.number().nullable().describe('Items counted before the first was deleted; null until then, and always for `take_out_of_use`.'),
    errorCode: z.enum(['graph_unavailable', 'internal', 'database_error']).nullable().describe('Why the step failed; null otherwise.'),
  }),
);

export const OntologyDeletionSchema = component(
  'OntologyDeletion',
  z.object({
    status: z.enum(['running', 'stopped']).describe('stopped: a step failed; POST /ontologies/{id}/deletion/continue goes on'),
    percent: z.number().describe('Whole, 0 to 99: an ontology that is gone answers 404.'),
    stepIndex: z.number().describe('1-based index of the step that runs or stopped.'),
    stepCount: z.number(),
    steps: z.array(OntologyDeletionStepSchema),
    errorCode: z.enum(['graph_unavailable', 'internal', 'database_error']).nullable().describe('Why it stopped'),
    startedAt: dateTime(),
    startedBy: z.object({
      id: z.string(),
      displayName: z.string().nullable(),
    }).nullable(),
    stoppedAt: dateTime().nullable(),
    updatedAt: dateTime().describe('Last progress or sign of life of the deletion'),
    canCancel: z.boolean().describe('Always false: a deletion cannot be cancelled'),
    canRetry: z.boolean().describe('True when the deletion stopped: POST /ontologies/{id}/deletion/continue, which still needs its permission'),
  }).describe('`deletion` in the ontology responses.'),
);

export const PreviewGraphSchema = component(
  'PreviewGraph',
  z.object({
    datasets: z.number(),
    fields: z.number(),
    metrics: z.number(),
    relationships: z.number(),
  }),
);

export const DeletionPreviewSchema = component(
  'DeletionPreview',
  z.object({
    chats: z.object({
      count: z.number(),
      people: z.number(),
      yours: z.number(),
      activeShares: z.number(),
    }).describe('Without benchmark chats. `people`: their owners; `activeShares`: links neither revoked nor expired.'),
    concepts: z.object({
      count: z.number(),
      byPeople: z.number(),
    }).describe('`byPeople`: added or reviewed by a person. An edit of a seeded draft changes neither column.'),
    verifiedQueries: z.number(),
    graph: PreviewGraphSchema.nullable().describe('Null when Neo4j did not answer in time, or there is no graph: never shown as 0.'),
    checkups: z.number(),
    semanticModel: z.union([z.object({ id: z.string(), name: z.string() }), HiddenSemanticModelSchema]).nullable().describe('Stays when the ontology goes. Null when the ontology has none.'),
    blockedBy: z.enum(['ONTOLOGY_BUILDING', 'ONTOLOGY_DELETING']).nullable(),
  }).describe('What deleting an ontology would remove: counts only, never a title, question or person.'),
);
