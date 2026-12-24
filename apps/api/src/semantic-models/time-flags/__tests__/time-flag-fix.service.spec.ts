import { Logger } from '@nestjs/common';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { field, shopModel } from '../../elements/__tests__/fixtures';
import { SemanticModelElementsService } from '../../elements/semantic-model-elements.service';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { hashSemanticModel } from '../../utils/semantic-model-hash';
import { formatFixTimeFlagsResult } from '../time-flag-cli';
import { setDatasetQuery } from '../../sources/dataset-source';
import { TimeFlagFixService } from '../time-flag-fix.service';

const SENTINEL = 'ZZ-SENTINEL-VALUE-ZZ';

/** The flagged fields of the `events` dataset: name, recorded type and what the column holds. */
const COLUMNS: Record<string, { type?: string; values?: string[] | Error }> = {
  discount: { type: 'real' },
  created: { type: 'date' },
  created_txt: { type: 'text', values: ['2031-01-31 00:00:00', '2031-02-01 00:00:00'] },
  comment: { type: 'text', values: [] },
  remark: { type: 'text', values: [SENTINEL, '2031-01-31'] },
  broken: { type: 'text', values: new Error(`cannot cast ${SENTINEL}`) },
  birth_txt: { type: 'text', values: ['2031-01-31'] },
  untyped: {},
};

function eventsModel(names = Object.keys(COLUMNS)) {
  const raw = shopModel();
  raw.semantic_model[0].datasets.push({
    name: 'events',
    source: 'lake.main.events',
    ai_context: { synonyms: [] },
    fields: names.map((n) =>
      field(n, { dimension: { is_time: true }, ai_context: { synonyms: [], ...(COLUMNS[n].type ? { data_type: COLUMNS[n].type } : {}) } }),
    ),
  });
  // Drop the shop fixture's own flagged field: it is recorded as text
  delete raw.semantic_model[0].datasets[1].fields[3].dimension;
  validateAndFixModel(raw);
  return checkOssieDocument(raw).document as any;
}

async function setup(documents: any[] = [eventsModel()]) {
  const prisma = createFakePrisma();
  for (const [i, model] of documents.entries()) {
    await prisma.semanticModel.create({
      data: { id: `m${i + 1}`, name: `m${i + 1}`, model, modelVersion: 4, connectionId: 'conn', databaseName: 'lake' },
    });
  }
  const elements = new SemanticModelElementsService(prisma);
  for (const m of prisma.models) if (m.model) await elements.ensureRows(m.id);
  const getTopColumnValues = jest.fn(async (...args: unknown[]) => {
    const values = COLUMNS[args[4] as string].values;
    if (values instanceof Error) throw values;
    return { data: values ?? [] };
  });
  const service = new TimeFlagFixService(prisma, { getTopColumnValues } as any, { getSettings: async () => ({}) } as any, elements);
  const flags = (i = 0) =>
    prisma.models[i].model.semantic_model[0].datasets
      .flatMap((d: any) => d.fields.map((f: any) => ({ key: `${d.name}.${f.name}`, dimension: f.dimension })))
      .filter((f: any) => f.dimension !== undefined)
      .map((f: any) => f.key);
  const row = (key: string) => prisma.elements.find((e: any) => e.kind === 'field' && e.key === key);
  return { prisma, service, elements, getTopColumnValues, flags, row };
}

const PLAN = [
  { key: 'events.discount', decision: 'clear', reason: 'not_a_date_type' },
  { key: 'events.created', decision: 'keep', reason: 'date_type' },
  { key: 'events.created_txt', decision: 'keep', reason: 'date_format' },
  { key: 'events.comment', decision: 'clear', reason: 'empty_column' },
  { key: 'events.remark', decision: 'clear', reason: 'no_date_format' },
  { key: 'events.broken', decision: 'left', reason: 'probe_failed' },
  { key: 'events.birth_txt', decision: 'left', reason: 'deny_pattern' },
  { key: 'events.untyped', decision: 'left', reason: 'unknown_type' },
];
const REMAINING = ['events.created', 'events.created_txt', 'events.broken', 'events.birth_txt', 'events.untyped'];

describe('TimeFlagFixService (#561)', () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  describe('a model with several sources (#647)', () => {
    async function twoSources(eventsSource: string) {
      const document = eventsModel(['created_txt', 'comment']);
      const events = document.semantic_model[0].datasets.find((d: any) => d.name === 'events');
      events.source = eventsSource;
      const t = await setup([document]);
      t.prisma.sources.splice(0, t.prisma.sources.length);
      for (const [position, key] of ['lake', 'ops'].entries()) {
        await t.prisma.semanticModelSource.create({ data: { semanticModelId: 'm1', position, key, connectionId: `conn-${key}`, databaseName: key } });
      }
      return t;
    }

    it('probes a field on the connection and database of its dataset', async () => {
      const t = await twoSources('ops.main.events');
      await t.service.fixAll({ dryRun: true });
      expect(t.getTopColumnValues.mock.calls.length).toBeGreaterThan(0);
      for (const call of t.getTopColumnValues.mock.calls) expect(call.slice(0, 2)).toEqual(['conn-ops', 'ops']);
    });

    it('leaves a field alone, and reads nothing, when the source of its dataset is unknown', async () => {
      const t = await twoSources('crm.main.events');
      const result = await t.service.fixAll({ dryRun: false });
      expect(result.models[0].fields.map((f: any) => [f.key, f.decision, f.reason])).toEqual([
        ['events.created_txt', 'left', 'probe_failed'],
        ['events.comment', 'left', 'probe_failed'],
      ]);
      expect(t.getTopColumnValues).not.toHaveBeenCalled();
      expect(t.flags()).toEqual(['events.created_txt', 'events.comment']);
      expect(logged.join(' ')).toContain('SourceUnknown');
    });

    it('leaves a field of a dataset whose query reads both sources alone, and reads nothing of either (#676)', async () => {
      const document = eventsModel(['created_txt', 'comment']);
      const events = document.semantic_model[0].datasets.find((d: any) => d.name === 'events');
      events.primary_key = ['created_txt'];
      setDatasetQuery(events, 'SELECT e.created_txt, n.comment FROM lake.main.events e JOIN ops.main.notes n ON n.id = e.id', ['lake', 'ops']);
      const t = await setup([document]);
      t.prisma.sources.splice(0, t.prisma.sources.length);
      for (const [position, key] of ['lake', 'ops'].entries()) {
        await t.prisma.semanticModelSource.create({ data: { semanticModelId: 'm1', position, key, connectionId: `conn-${key}`, databaseName: key } });
      }

      const result = await t.service.fixAll({ dryRun: false });

      expect(result.failed).toEqual([]);
      expect(result.models[0].written).toBe(false);
      expect(result.models[0].fields.map((f: any) => [f.key, f.decision, f.reason])).toEqual([
        ['events.created_txt', 'left', 'probe_failed'],
        ['events.comment', 'left', 'probe_failed'],
      ]);
      // No column of a table of either connection stands in for a column of the query
      expect(t.getTopColumnValues).not.toHaveBeenCalled();
      expect(t.flags()).toEqual(['events.created_txt', 'events.comment']);
    });
  });

  it('clears wrong flags in one write, raises the version once and keeps the rows in step', async () => {
    const t = await setup();
    Object.assign(t.row('events.discount'), { reviewStatus: 'accepted', decidedByUserId: 'u1' });
    const rows = t.prisma.elements.length;
    const hash = hashSemanticModel(t.prisma.models[0].model);
    const write = jest.spyOn(t.prisma.semanticModel, 'updateMany');

    const result = await t.service.fixAll();

    expect(result).toEqual({ scanned: 1, failed: [], models: [{ modelId: 'm1', fields: PLAN, written: true, modelVersion: 5 }] });
    expect(t.flags()).toEqual(REMAINING);
    expect(write).toHaveBeenCalledTimes(1);
    expect(t.prisma.models[0]).toMatchObject({ modelVersion: 5, specValid: true });
    expect(t.prisma.elements).toHaveLength(rows);
    // Not a person's edit: the decision stays and regeneration may still replace the field
    expect(t.row('events.discount')).toMatchObject({ reviewStatus: 'accepted', decidedByUserId: 'u1', editedByUser: false });
    expect(t.row('events.comment')).toMatchObject({ reviewStatus: 'needs_review', editedByUser: false });
    // An ontology built before the fix reads as out of date
    expect(hashSemanticModel(t.prisma.models[0].model)).not.toBe(hash);
  });

  it('reads text columns the way the profile step does, and never a deny-pattern column', async () => {
    const t = await setup();
    await t.service.fixAll();
    expect(t.getTopColumnValues.mock.calls.map((c) => c[4])).toEqual(['created_txt', 'comment', 'remark', 'broken']);
    expect(t.getTopColumnValues.mock.calls[0]).toEqual(['conn', 'lake', 'main', 'events', 'created_txt', 1000, 10]);
  });

  it('audits ids and counts only; no value reaches a log, the audit or the output', async () => {
    const t = await setup();
    const result = await t.service.fixAll();
    expect(t.prisma.audits).toHaveLength(1);
    expect(t.prisma.audits[0]).toMatchObject({
      actorUserId: null,
      action: 'semantic_model.time_flags_cleared',
      targetType: 'semantic_model',
      targetId: 'm1',
      meta: {
        semanticModelId: 'm1',
        elementIds: expect.arrayContaining(['events.discount', 'events.comment', 'events.remark'].map((k) => t.row(k).id)),
        cleared: 3,
        kept: 2,
        left: 3,
        modelVersion: 5,
      },
    });
    const text = [...logged, JSON.stringify(t.prisma.audits), ...formatFixTimeFlagsResult(result, false)].join('\n');
    expect(logged.join('\n')).toContain('events.broken could not be probed (Error)');
    expect(text).not.toContain(SENTINEL);
    expect(text).not.toContain('2031-');
  });

  it('changes nothing on a second run', async () => {
    const t = await setup();
    await t.service.fixAll();
    const stored = JSON.stringify(t.prisma.models[0]);
    const again = await t.service.fixAll();
    expect(again.models[0]).toMatchObject({ written: false, modelVersion: 5 });
    expect(again.models[0].fields.map((f) => f.key)).toEqual(REMAINING);
    expect(JSON.stringify(t.prisma.models[0])).toBe(stored);
    expect(t.prisma.audits).toHaveLength(1);
  });

  it('writes nothing on a dry run and gives the same plan', async () => {
    const t = await setup();
    t.prisma.elements.splice(0); // a model with no rows yet does not get them either
    const stored = JSON.stringify(t.prisma.models);
    const result = await t.service.fixAll({ dryRun: true });
    expect(result.models).toEqual([{ modelId: 'm1', fields: PLAN, written: false, modelVersion: 4 }]);
    expect(JSON.stringify(t.prisma.models)).toBe(stored);
    expect(t.prisma.elements).toHaveLength(0);
    expect(t.prisma.audits).toHaveLength(0);
  });

  it('refuses the write when the model changed after it was read, and goes on with the others', async () => {
    const t = await setup([eventsModel(['remark']), eventsModel(['discount']), null]);
    t.getTopColumnValues.mockImplementationOnce(async () => {
      t.prisma.models[0].modelVersion = 9; // someone saves during the probe
      return { data: ['a'] };
    });
    const result = await t.service.fixAll();
    expect(result.scanned).toBe(3);
    expect(result.failed).toEqual([{ modelId: 'm1', reason: expect.stringMatching(/^MODEL_VERSION_STALE: /) }]);
    expect(t.flags(0)).toEqual(['events.remark']);
    expect(t.prisma.models[0].modelVersion).toBe(9);
    expect(result.models).toMatchObject([
      { modelId: 'm2', written: true },
      { modelId: 'm3', fields: [], written: false },
    ]);
  });

  it('fixes only the model asked for, and reports an unknown id', async () => {
    const t = await setup([eventsModel(['discount']), eventsModel(['discount'])]);
    expect((await t.service.fixAll({ modelId: 'm2' })).models.map((m) => m.modelId)).toEqual(['m2']);
    expect(t.flags(0)).toEqual(['events.discount']);
    expect(t.flags(1)).toEqual([]);
    expect((await t.service.fixAll({ modelId: 'nope' })).failed).toEqual([{ modelId: 'nope', reason: expect.stringMatching(/^MODEL_NOT_FOUND/) }]);
  });

  it('reports an unexpected error by class only: its message can quote the document', async () => {
    const t = await setup([eventsModel(['discount'])]);
    jest.spyOn(t.prisma.semanticModel, 'updateMany').mockRejectedValue(new TypeError(`Invalid value ${SENTINEL}`));
    const result = await t.service.fixAll();
    expect(result.failed).toEqual([{ modelId: 'm1', reason: 'TypeError' }]);
  });
});
