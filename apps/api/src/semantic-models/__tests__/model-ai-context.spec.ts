/**
 * #1223: an edit of the model's own `ai_context` (instructions, examples):
 * what `update` answers, what it records, and where the text goes after a
 * rebuild. In-memory Prisma.
 */
import { Logger } from '@nestjs/common';
import { insertedChangeItems } from '../../../test/helpers/change-history-tables';
import { buildSemanticContextSection } from '../../data-agent/agent/prompts/metrics.prompt';
import { buildGraphPayload } from '../../ontologies/utils/graph-payload.util';
import { checkOssieDocument } from '../agent/osi/ossie-document';
import { validateAndFixModel } from '../agent/validation/structural-validator';
import { createFakePrisma } from '../elements/__tests__/fake-prisma';
import { shopModel } from '../elements/__tests__/fixtures';
import { SemanticModelsService } from '../semantic-models.service';
import { hashSemanticModel } from '../utils/semantic-model-hash';
import { openAccess } from '../../../test/helpers/open-access';
import { asAdmin } from '../../../test/helpers/people';

const INSTRUCTIONS = 'Los montos están en colones.';
const EXAMPLE = 'Ventas netas por región';

function ossieShop() {
  const raw = shopModel();
  validateAndFixModel(raw);
  return checkOssieDocument(raw).document as any;
}

const logged: string[] = [];

beforeEach(() => {
  logged.length = 0;
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
  }
});
afterEach(() => jest.restoreAllMocks());

/** A stored model with one ontology built from it and one built before hashes were stored. */
async function world() {
  const prisma = createFakePrisma();
  const document = ossieShop();
  const { id } = await prisma.semanticModel.create({
    data: { name: 'shop', model: document, modelVersion: 1, connectionId: 'conn', databaseName: 'db' },
  });
  await prisma.ontology.create({ data: { id: 'o-1', name: 'Ventas', semanticModelId: id, sourceModelHash: hashSemanticModel(document), sourceModelVersion: 1 } });
  await prisma.ontology.create({ data: { id: 'o-2', name: 'Antigua', semanticModelId: id } });
  const none = undefined;
  const service = new SemanticModelsService(prisma, none, none, none, none, none, none, none, none, openAccess(prisma));

  const next = JSON.parse(JSON.stringify(document));
  next.semantic_model[0].ai_context = { ...next.semantic_model[0].ai_context, instructions: INSTRUCTIONS, examples: [EXAMPLE] };
  const save = (model: unknown = next) => service.update(id, { model } as any, asAdmin('u-1'), 1) as Promise<any>;
  return { prisma, service, id, document, next, save };
}

describe('PATCH: ontologiesOutOfDate', () => {
  it('names the ontologies that the saved document leaves out of date', async () => {
    const { save } = await world();
    expect((await save()).ontologiesOutOfDate).toEqual([{ id: 'o-1', name: 'Ventas', builtFromVersion: 1 }]);
  });

  it('is empty when the saved document is the one the graphs were built from', async () => {
    const { save, document } = await world();
    expect((await save(document)).ontologiesOutOfDate).toEqual([]);
  });

  it('is absent when the list cannot be read; the save succeeds and the log has no error message', async () => {
    const { prisma, save } = await world();
    prisma.ontology.findMany = async () => {
      throw new Error('connection to secret-host refused');
    };

    const result = await save();

    expect(result).not.toHaveProperty('ontologiesOutOfDate');
    expect(result.modelVersion).toBe(2);
    expect(prisma.models[0].model.semantic_model[0].ai_context.instructions).toBe(INSTRUCTIONS);
    expect(logged.join('\n')).toContain('out-of-date ontologies could not be read (Error)');
    expect(logged.join('\n')).not.toContain('secret-host');
  });

  it('is absent, and nothing is read, for a change of the name only', async () => {
    const { prisma, service, id } = await world();
    const read = jest.spyOn(prisma.ontology, 'findMany');

    const result = await service.update(id, { name: 'Tienda' } as any, asAdmin('u-1'));

    expect(result).not.toHaveProperty('ontologiesOutOfDate');
    expect(read).not.toHaveBeenCalled();
  });
});

describe('an edit of the model ai_context only', () => {
  it('records one version of the model, and neither the audit rows nor the logs hold the text', async () => {
    const { prisma, save } = await world();

    await save();

    const versions = prisma.changeVersion.create.mock.calls.map(([{ data }]: any) => data);
    expect(versions.map((v: any) => [v.action, v.version])).toEqual([['baseline', 1], ['model_edited', 2]]);
    const items = prisma.$executeRaw.mock.calls.flatMap(([query]: any) => insertedChangeItems(query) ?? []);
    const edited = items.filter((i: any) => JSON.stringify(i).includes(INSTRUCTIONS));
    expect(edited).toHaveLength(1);
    expect(edited[0]).toMatchObject({ kind: 'model', change: 'changed' });
    // The baseline holds every element; the edit holds the model alone
    expect(items.filter((i: any) => i.change === 'changed')).toEqual(edited);

    expect(prisma.audits.map((a: any) => a.action)).toEqual(['semantic_models:update']);
    for (const text of [INSTRUCTIONS, EXAMPLE]) {
      expect(JSON.stringify(prisma.audits)).not.toContain(text);
      expect(logged.join('\n')).not.toContain(text);
    }
  });

  it('reaches "Model Context" of the Data Agent prompt through the graph of a rebuild', async () => {
    const { prisma, save } = await world();
    await save();

    const { meta } = buildGraphPayload(prisma.models[0].model);

    expect(meta.aiContext).toBe(`${INSTRUCTIONS}\n\nExamples:\n- ${EXAMPLE}`);
    const section = buildSemanticContextSection({ metrics: [], modelContext: meta }, [], 'postgresql', 'any');
    expect(section).toContain('## Model Context');
    expect(section).toContain(meta.aiContext);
  });
});
