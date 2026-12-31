/**
 * NF.4 (#1488): the Executor gives a step's result columns the format the
 * semantic model states.
 */
import { createExecutorNode } from '../executor.node';
import { replaceElementSchema } from '../../../../semantic-models/dto/elements.dto';
import { ElementAuthoringService } from '../../../../semantic-models/elements/element-authoring.service';
import { SemanticModelElementsService } from '../../../../semantic-models/elements/semantic-model-elements.service';
import { authoringDocument } from '../../../../semantic-models/elements/__tests__/authoring-fixtures';
import { createFakePrisma } from '../../../../semantic-models/elements/__tests__/fake-prisma';
import { SemanticModelSourcesService } from '../../../../semantic-models/sources/semantic-model-sources.service';
import { SourceChoiceService } from '../../../../semantic-models/sources/source-choice';
import { asAdmin } from '../../../../../test/helpers/people';
import { DataAgentStateType } from '../../state';
import { modelFormats } from '../../utils/model-formats';
import { setKnectaValues } from '../../../../semantic-models/agent/osi/knecta-extensions';

const format = { kind: 'amount', decimals: 2, currency: 'USD' };

const model = {
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        {
          name: 'sales',
          source: 'db.public.sales',
          fields: [
            {
              name: 'net_amount',
              expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'net_amount' }] },
              custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { number_format: format } }) }],
            },
          ],
        },
      ],
    },
  ],
};

/** Runs one `SUM` over `column` through the Executor with the formats of `stored`. */
async function answerWith(stored: unknown, table: string, column: string, emit: (event: any) => void = () => undefined) {
  const discovery = {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: {} }),
    executeQuery: jest.fn().mockResolvedValueOnce({ data: { rowCount: 1, columns: ['total'], rows: [['12.5']], truncated: false }, timings: {} }),
  };
  const node = createExecutorNode(
    {}, {}, discovery as any, {} as any, 'conn-1', 'db', emit, { trace: jest.fn() } as any,
    null, {}, null, false, 100, null, null, null, null,
    modelFormats(stored, [{ key: 'a', connectionId: 'conn-1', databaseName: 'db' } as any]),
  );

  return node({
    userQuestion: 'Total sales',
    databaseType: 'postgresql',
    plan: { complexity: 'simple', ambiguities: [], steps: [{ id: 1, description: 'Total', strategy: 'sql', dependsOn: [], datasets: [table], expectedOutput: 'table' }] },
    joinPlan: null,
    querySpecs: [{ stepId: 1, description: 'Total', fullSql: `SELECT SUM(${column}) AS total FROM public.${table}`, expectedColumns: [], notes: '' }],
    toolCalls: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
  } as unknown as DataAgentStateType);
}

it('stores the format of the model on a sum of the field', async () => {
  const out = await answerWith(model, 'sales', 'net_amount');

  expect(out.stepResults![0].columns![0].format).toEqual({ ...format, source: 'model' });
});

// #1489: what a person saves in the field editor reaches the next answer
it('gives a sum of a field the currency a person saved on it', async () => {
  const prisma = createFakePrisma();
  const { id } = await prisma.semanticModel.create({
    data: { name: 'shop', model: authoringDocument(), modelVersion: 1, connectionId: 'conn-1', databaseName: 'db' },
  });
  const elements = new SemanticModelElementsService(prisma);
  await elements.ensureRows(id);
  const authoring = new ElementAuthoringService(
    prisma, elements, new SemanticModelSourcesService(prisma), new SourceChoiceService(prisma, {} as never), { emit: jest.fn() } as any,
  );
  const stored = () => prisma.models[0].model;
  const field = () => stored().semantic_model[0].datasets.find((d: any) => d.name === 'orders').fields.find((f: any) => f.name === 'amount');
  expect((await answerWith(stored(), 'orders', 'amount')).stepResults![0].columns![0].format?.currency).toBeUndefined();

  // The fragment the field editor sends: the stored field with `number_format` in the Knecta extension
  const fragment = JSON.parse(JSON.stringify(field()));
  setKnectaValues(fragment, { number_format: format });
  const row = prisma.elements.find((e: any) => e.kind === 'field' && e.key === 'orders.amount');
  await authoring.replace(id, row.id, replaceElementSchema.parse({ fragment }), 1, asAdmin('00000000-0000-4000-8000-000000000001'));

  const emit = jest.fn();
  const out = await answerWith(stored(), 'orders', 'amount', emit);

  const saved = { ...format, source: 'model' };
  expect(out.stepResults![0].columns![0].format).toEqual(saved);
  // And the live event of the step carries it too
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'step_result', columns: ['total'], formats: [saved] }));
});
