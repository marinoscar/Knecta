/** #639: `source_key` in the stored and exported documents, the hash, the graph and the prompts. */
import { buildGraphPayload } from '../../../ontologies/utils/graph-payload.util';
import { metricPromptDatasets } from '../../agent/nodes/propose-metrics';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { inlineKnectaDocument, withKnectaInline } from '../../agent/osi/knecta-extensions';
import { exportToOssie03, validateOssie03Document } from '../../agent/osi/ossie-03';
import { compactView } from '../../agent/verify/verify-findings';
import { checkDocument } from '../../interchange/import-document';
import { hashSemanticModel } from '../../utils/semantic-model-hash';
import { statedSourceKey } from '../dataset-source';
import { SOURCES, dataset, extension, field, twoSourceModel } from './two-sources.fixture';

const knectaData = (element: any) =>
  (element.custom_extensions ?? []).map((e: any) => (typeof e.data === 'string' ? JSON.parse(e.data) : e.data));

describe('a stored two-source document', () => {
  it('validates against the Ossie 0.1.1 schema and Knecta’s structure checks', () => {
    const checked = checkOssieDocument(twoSourceModel());
    expect(checked.schema.problems).toEqual([]);
    expect(checked.schema.valid).toBe(true);
    expect(checkDocument(twoSourceModel()).errors).toEqual([]);
  });

  it('keeps every source a complete database.schema.table, without the extension too', () => {
    for (const d of twoSourceModel().semantic_model[0].datasets) expect(d.source.split('.')).toHaveLength(3);
  });

  it('keeps `source_key` when it is normalized', () => {
    const datasets = (checkOssieDocument(twoSourceModel()).document as any).semantic_model[0].datasets;
    expect(datasets.map(statedSourceKey)).toEqual(['ventas', 'ventas', 'ops', 'ops']);
  });

  it('holds no connection id', () => {
    expect(JSON.stringify(twoSourceModel())).not.toMatch(/conn-ventas|conn-ops|connectionId/);
  });
});

describe('the 0.3 export of a two-source model', () => {
  const { document } = exportToOssie03(twoSourceModel(), SOURCES);
  const datasets = (document as any).datasets;

  it('validates against the 0.3.0.dev0 schema', () => {
    expect(validateOssie03Document(document).problems).toEqual([]);
  });

  it('names each table by identifier list', () => {
    expect(datasets.map((d: any) => d.source)).toEqual([
      { kind: 'table', identifier: ['erp', 'public', 'orders'] },
      { kind: 'table', identifier: ['erp', 'public', 'customers'] },
      { kind: 'table', identifier: ['ops', 'public', 'orders'] },
      { kind: 'table', identifier: ['ops', 'public', 'customers'] },
    ]);
  });

  it('carries the source key in nonportable_extensions, vendor KNECTA, data an object', () => {
    const [first] = datasets;
    const entry = first.nonportable_extensions.find((e: any) => e.vendor_name === 'KNECTA');
    expect(entry.data).toMatchObject({ source_key: 'ventas' });
  });

  it('holds no connection id', () => {
    expect(JSON.stringify(document)).not.toMatch(/conn-ventas|conn-ops|connectionId/);
  });

  const exportOne = (source: string, sources = [{ key: 'lake', connectionId: 'c', databaseName: null as string | null }]) =>
    (exportToOssie03({ semantic_model: [{ name: 'm', datasets: [dataset('d', source, null, [field('id')])] }] }, sources).document as any)
      .datasets[0].source;

  it('has two parts when neither `source` nor the source of the model names a database', () => {
    expect(exportOne('public.orders')).toEqual({ kind: 'table', identifier: ['public', 'orders'] });
    expect(exportOne('public.orders', [])).toEqual({ kind: 'table', identifier: ['public', 'orders'] });
  });

  it('takes the database of the source of the model for two parts', () => {
    expect(exportOne('public.orders', [{ key: 'v', connectionId: 'c', databaseName: 'erp' }])).toEqual({
      kind: 'table',
      identifier: ['erp', 'public', 'orders'],
    });
  });

  it('writes raw names, without quoting', () => {
    expect(exportOne('"my.db".public."order.""items"""')).toEqual({ kind: 'table', identifier: ['my.db', 'public', 'order."items"'] });
  });

  it('leaves a query, or one name, as text', () => {
    expect(exportOne('SELECT 1')).toBe('SELECT 1');
    expect(exportOne('orders')).toBe('orders');
  });
});

describe('the model hash', () => {
  const single = () => ({ semantic_model: [{ name: 'm', datasets: [dataset('d', 'erp.public.orders', null, [field('id')])] }] });
  const keyed = (key: string) => ({ semantic_model: [{ name: 'm', datasets: [dataset('d', 'erp.public.orders', key, [field('id')])] }] });

  it('holds `source_key`: another source is another table', () => {
    expect(hashSemanticModel(keyed('ventas'))).not.toBe(hashSemanticModel(single()));
    expect(hashSemanticModel(keyed('ventas'))).not.toBe(hashSemanticModel(keyed('ops')));
    expect(hashSemanticModel(keyed('ops'))).toBe(hashSemanticModel(keyed('ops')));
  });

  it('holds it beside other Knecta values of the dataset', () => {
    const model = (key: string) => ({
      semantic_model: [{ name: 'm', datasets: [{ name: 'd', source: 'a.b.c', fields: [], custom_extensions: extension({ label: 'L', source_key: key }) }] }],
    });
    expect(hashSemanticModel(model('ventas'))).not.toBe(hashSemanticModel(model('ops')));
    const inline = (inlineKnectaDocument(model('ops')) as any).semantic_model[0].datasets[0];
    expect(inline.label).toBe('L');
    expect(statedSourceKey(inline)).toBe('ops');
  });
});

describe('`source_key` reaches no ai_context, graph or prompt', () => {
  const model = twoSourceModel();
  // A dataset with other Knecta values beside the key
  model.semantic_model[0].datasets[0].custom_extensions = extension({ source_key: 'ventas', label: 'Orders' });
  const SECRET = /source_key|ventas/;

  it('is not merged into ai_context', () => {
    for (const d of model.semantic_model[0].datasets) {
      const inline: any = withKnectaInline(d, 'dataset');
      expect(JSON.stringify([inline.ai_context ?? null, inline])).not.toMatch(SECRET);
      const kept: any = withKnectaInline(d, 'dataset', { keepIdentity: true });
      expect(JSON.stringify(kept.ai_context ?? null)).not.toMatch(SECRET);
      expect(knectaData(kept)).toEqual([{ knecta: { source_key: expect.any(String) } }]);
    }
  });

  it('is in the graph payload as the `sourceKey` of a dataset node only (#648)', () => {
    const payload = buildGraphPayload(model);
    expect(payload.datasetNodes.map((d) => d.sourceKey)).toEqual(['ventas', 'ventas', 'ops', 'ops']);
    const rest = { ...payload, datasetNodes: payload.datasetNodes.map(({ sourceKey: _, ...d }) => d) };
    expect(JSON.stringify(rest)).not.toMatch(SECRET);
  });

  it('is not in what the metric and reviewer prompts receive', () => {
    const def = model.semantic_model[0];
    expect(JSON.stringify(metricPromptDatasets(def.datasets, def.relationships, []))).not.toMatch(SECRET);
    expect(JSON.stringify(compactView(model))).not.toMatch(SECRET);
  });
});
