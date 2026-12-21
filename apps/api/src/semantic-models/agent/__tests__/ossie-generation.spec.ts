/**
 * SMQ.4 (#312): every model the generator writes matches the official Ossie
 * 0.1.1 schema. The whole graph runs with a stubbed chat model and a stubbed
 * discovery service (no warehouse, no paid call): tables are profiled and
 * described (SMQ.6), and the document handed to Prisma is validated.
 */
import { routeAfterValidation } from '../graph';
import { createValidateModelNode } from '../nodes/validate-model';
import { validateOssieDocument } from '../osi/ossie-schema-validator';
import { readKnectaExtension } from '../osi/knecta-extensions';
import { runGeneration, service } from './helpers/generation-stubs';

describe('generation writes Ossie 0.1.1 documents (SMQ.4)', () => {
  it('the stored document validates, with Knecta values in the extension and the result recorded', async () => {
    const { prisma, final } = await runGeneration({ source: 'database_constraint', confidence: 'high', overlap_ratio: 1 });

    expect(prisma.semanticModel.create).toHaveBeenCalledTimes(1);
    const data = prisma.semanticModel.create.mock.calls[0][0].data;
    const result = validateOssieDocument(data.model);
    expect(result.problems).toEqual([]);
    expect(result.valid).toBe(true);
    expect(data.model.version).toBe('0.1.1');
    expect(data).toMatchObject({ specVersion: '0.1.1', specValid: true, specProblems: [] });
    expect(data.specValidatedAt).toBeInstanceOf(Date);
    expect(final.specValidation).toMatchObject({ valid: true, specVersion: '0.1.1' });

    // The run report is stored with the same write that completes the run (SMQ.2)
    const runUpdate = prisma.semanticModelRun.update.mock.calls[0][0];
    expect(runUpdate.data).toMatchObject({ status: 'completed', semanticModelId: 'model-1' });
    expect(runUpdate.data.report).toMatchObject({ version: 1, validation: { fatal: [] } });

    const def = data.model.semantic_model[0];
    const orders = def.datasets.find((d: any) => d.name === 'orders');
    expect(orders.label).toBeUndefined();
    expect(readKnectaExtension(orders)).toEqual({ label: 'Customer Orders' });
    const id = orders.fields.find((f: any) => f.name === 'id');
    expect(id.ai_context).not.toHaveProperty('data_type');
    expect(readKnectaExtension(id)).toMatchObject({ data_type: 'integer', is_primary_key: true });
    const status = orders.fields.find((f: any) => f.name === 'status');
    expect(readKnectaExtension(status).sample_data).toEqual(['open']);

    // SMQ.7: relationships are built in code from the proven candidate; the
    // cardinality and the proof outcome live in the Knecta extension
    const rel = def.relationships[0];
    expect(rel.ai_context ?? {}).toEqual({});
    expect(readKnectaExtension(rel)).toMatchObject({
      source: 'database_constraint',
      cardinality: 'many_to_one',
      check_status: 'passed',
      column_types: { from_columns: { customer_id: { data_type: 'integer' } }, to_columns: { id: { data_type: 'integer' } } },
    });
  });

  it('a document the schema refuses fails the run before anything is saved', async () => {
    const node = createValidateModelNode({ invoke: jest.fn(async () => ({ content: 'OK' })) } as any, service as any, 'run-1', jest.fn());
    const model = {
      semantic_model: [
        {
          name: 'Bad',
          datasets: [
            {
              name: 'orders',
              source: 'shop.public.orders',
              fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] }, colour: 'red' }],
            },
          ],
        },
      ],
    };
    const state = await node({ semanticModel: model, tokensUsed: { prompt: 0, completion: 0, total: 0 } } as any);

    // No throw: the problems become fatal entries and the graph routes to fail_run (SMQ.2)
    expect(state.validation?.fatal).toEqual([
      'Ossie schema: /semantic_model/0/datasets/0/fields/0/colour unknown property "colour" (not in the Ossie 0.1.1 schema)',
    ]);
    expect(state.specValidation).toMatchObject({ valid: false, specVersion: '0.1.1' });
    expect(state.review).toMatchObject({ ran: false, skippedReason: 'fatal_validation_issues' });
    expect(state.error).toMatch(/does not match the Ossie 0\.1\.1 schema/);
    expect(routeAfterValidation({ ...(state as any), validation: state.validation } as any)).toBe('fail_run');
  });
});
