import { SemanticModelElementsService } from '../semantic-model-elements.service';
import { SemanticModelsService } from '../../semantic-models.service';
import { SemanticModelInterchangeService } from '../../interchange/semantic-model-interchange.service';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { createFakePrisma } from './fake-prisma';
import { shopModel } from './fixtures';
import { asAdmin } from '../../../../test/helpers/people';

/** #587: which edits of a model document take a passed check back to `not_checked`. */
const USER = '00000000-0000-4000-8000-000000000001';
const EVIDENCE = { dryRun: { outcome: 'passed' } };

async function setup() {
  const raw: any = shopModel();
  validateAndFixModel(raw);
  const prisma = createFakePrisma();
  const model = await prisma.semanticModel.create({
    data: { name: 'shop', model: checkOssieDocument(raw).document, modelVersion: 1, connectionId: 'c', databaseName: 'db' },
  });
  prisma.models[0].connection = null;
  await new SemanticModelElementsService(prisma).ensureRows(model.id);
  const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
  // Every metric and relationship starts checked and accepted
  for (const e of prisma.elements) {
    if (e.kind === 'metric' || e.kind === 'relationship') {
      Object.assign(e, { reviewStatus: 'accepted', checkStatus: 'passed', reasonCode: null, evidence: { ...EVIDENCE } });
    }
  }
  /** A copy of the stored document with a change made to its model definition. */
  const edited = (change: (def: any) => void) => {
    const next = JSON.parse(JSON.stringify(prisma.models[0].model));
    change(next.semantic_model[0]);
    return next;
  };
  return { prisma, row, edited, id: model.id as string };
}

const PASSED = { reviewStatus: 'accepted', checkStatus: 'passed', reasonCode: null, evidence: EVIDENCE };
const RESET = { reviewStatus: 'accepted', checkStatus: 'not_checked', reasonCode: null, evidence: { formulaEdited: true } };
const newFormula = (def: any) => {
  def.metrics[0].expression.dialects[0].expression = 'SUM(orders.order_id)';
};

describe('PATCH of the model document and check status (#587)', () => {
  const patch = async (change: (def: any) => void) => {
    const t = await setup();
    await new SemanticModelsService(t.prisma).update(t.id, { model: t.edited(change) }, asAdmin(USER), 1);
    return t;
  };

  it('resets a passed metric when its expression is edited, keeping the review status', async () => {
    const t = await patch(newFormula);
    expect(t.row('metric', 'total_revenue')).toMatchObject(RESET);
    expect(t.row('metric', 'order_count')).toMatchObject(PASSED);
  });

  it('clears the reason code of the earlier check', async () => {
    const t = await setup();
    Object.assign(t.row('metric', 'total_revenue'), { checkStatus: 'failed', reasonCode: 'returns_null' });
    await new SemanticModelsService(t.prisma).update(t.id, { model: t.edited(newFormula) }, asAdmin(USER), 1);
    expect(t.row('metric', 'total_revenue')).toMatchObject(RESET);
  });

  it.each([
    ['description', (def: any) => (def.metrics[0].description = 'Other text')],
    ['synonyms', (def: any) => (def.metrics[0].ai_context = { synonyms: ['ventas'] })],
    ['ai_context instructions', (def: any) => (def.metrics[0].ai_context = { instructions: 'Use for sales' })],
  ])('keeps passed when only the %s changes', async (_what, change) => {
    const t = await patch(change);
    expect(t.row('metric', 'total_revenue')).toMatchObject({ ...PASSED, editedByUser: true });
  });

  it('keeps passed on a rename, which keeps the row', async () => {
    const t = await setup();
    const id = t.row('metric', 'total_revenue').id;
    const next = t.edited((def) => (def.metrics[0].name = 'revenue'));
    await new SemanticModelsService(t.prisma).update(t.id, { model: next }, asAdmin(USER), 1);
    expect(t.row('metric', 'revenue')).toMatchObject({ ...PASSED, id });
  });

  it('still resets a relationship whose join is edited', async () => {
    const t = await patch((def) => (def.relationships[0].from_columns = ['order_id']));
    expect(t.row('relationship', 'orders_to_customers')).toMatchObject({
      reviewStatus: 'accepted',
      checkStatus: 'not_checked',
      reasonCode: null,
      evidence: { joinEdited: true },
    });
    expect(t.row('metric', 'total_revenue')).toMatchObject(PASSED);
  });
});

describe('import and check status (#587)', () => {
  const importing = async (change: (def: any) => void) => {
    const t = await setup();
    const service = new SemanticModelInterchangeService(t.prisma, {} as any);
    await service.importDocument(t.id, { document: t.edited(change), mode: 'replace' }, 1, asAdmin(USER));
    return t;
  };

  // An import makes every changed element new to review, so review status and evidence go too
  it('resets a passed metric whose expression the import changes, and no other', async () => {
    const t = await importing(newFormula);
    expect(t.row('metric', 'total_revenue')).toMatchObject({
      reviewStatus: 'needs_review',
      checkStatus: 'not_checked',
      reasonCode: null,
      evidence: {},
    });
    expect(t.row('metric', 'order_count')).toMatchObject(PASSED);
  });

  it('also resets a metric whose description alone the import changes', async () => {
    const t = await importing((def) => (def.metrics[0].description = 'Other text'));
    expect(t.row('metric', 'total_revenue')).toMatchObject({ reviewStatus: 'needs_review', checkStatus: 'not_checked' });
  });
});
