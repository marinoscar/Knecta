/**
 * NF.4 (#1488): a number format stored on a field or a metric. It changes how a
 * value is shown and nothing about the data: not the model hash, the graph, the
 * structure or a check. It is still an edit of the element.
 */
import { buildGraphPayload } from '../../ontologies/utils/graph-payload.util';
import { changedFields } from '../../change-history/diff';
import { structureChanges } from '../access/model-structure';
import { readNumberFormat } from '../agent/osi/number-format-value';
import { exportToOssie03, importFromOssie03 } from '../agent/osi/ossie-03';
import { checkOssieDocument } from '../agent/osi/ossie-document';
import { validateAndFixModel } from '../agent/validation/structural-validator';
import { checkCandidate } from '../elements/candidate-fragment';
import { extractElements, replaceElementFragment, summarizeFragment } from '../elements/element-document';
import { planElementReplace } from '../elements/element-replace';
import { planReconcile } from '../elements/reconcile-elements';
import { field, shopModel } from '../elements/__tests__/fixtures';
import { checkDocument, parseImportDocument } from '../interchange/import-document';
import { readImportDocument } from '../interchange/import-ossie-03';
import { mergeRegeneration } from '../regeneration/merge-regeneration';
import type { MergeRow } from '../regeneration/regeneration-types';
import { hashSemanticModel } from '../utils/semantic-model-hash';
import { inlineKnectaDocument } from '../agent/osi/knecta-extensions';

const AMOUNT = { kind: 'amount', decimals: 2, currency: 'USD' };
const PERCENT = { kind: 'percent', percent_scale: 'fraction' };

const extension = (knecta: Record<string, unknown>) => ({ vendor_name: 'COMMON', data: JSON.stringify({ knecta }) });

/** The shop model as it is stored (Knecta values in extensions). */
function stored(): any {
  const raw = shopModel();
  raw.semantic_model[0].metrics[1].custom_extensions = [extension({ label: 'Orders' })];
  validateAndFixModel(raw);
  return checkOssieDocument(raw).document;
}

const fieldOf = (doc: any, name = 'amount') => doc.semantic_model[0].datasets[1].fields.find((f: any) => f.name === name);
const metricOf = (doc: any, i = 0) => doc.semantic_model[0].metrics[i];

/** A copy of `doc` with a format on one element; `null` takes it away. */
function withFormat(doc: any, target: (d: any) => any, format: unknown): any {
  const copy = JSON.parse(JSON.stringify(doc));
  const element = target(copy);
  const list: any[] = element.custom_extensions ?? [];
  const i = list.findIndex((e) => e.data.startsWith('{"knecta"'));
  const knecta = i < 0 ? {} : JSON.parse(list[i].data).knecta;
  if (format === null) delete knecta.number_format;
  else knecta.number_format = format;
  if (Object.keys(knecta).length === 0) list.splice(i, 1);
  else if (i < 0) list.push(extension(knecta));
  else list[i] = extension(knecta);
  if (list.length > 0) element.custom_extensions = list;
  else delete element.custom_extensions;
  return copy;
}

const TARGETS: Array<[string, (d: any) => any]> = [
  ['a field with other extension values', (d) => fieldOf(d)],
  ['a field without an extension', (d) => {
    const f = fieldOf(d, 'order_id');
    delete f.custom_extensions;
    return f;
  }],
  ['a metric with other extension values', (d) => metricOf(d, 1)],
  ['a metric without an extension', (d) => metricOf(d, 0)],
];

describe.each(TARGETS)('a number format on %s', (_name, target) => {
  const base = () => {
    const doc = stored();
    target(doc);
    return doc;
  };

  it('leaves the model hash and the graph as they are, set, changed and removed', () => {
    const before = base();
    const set = withFormat(before, target, AMOUNT);
    const changed = withFormat(set, target, PERCENT);
    const removed = withFormat(changed, target, null);
    for (const doc of [set, changed, removed]) {
      expect(hashSemanticModel(doc)).toBe(hashSemanticModel(before));
      expect(buildGraphPayload(doc)).toEqual(buildGraphPayload(before));
    }
  });

  it('is an edit of the element, with no join or formula to check again and no change of structure', () => {
    const before = base();
    const after = withFormat(before, target, AMOUNT);
    const rows = extractElements(before).map((e, i) => ({ id: `r${i}`, kind: e.kind, key: e.key, inModel: true }));
    const plan = planReconcile({ previous: before, next: after, rows, markEdits: true });
    expect(plan.edited).toHaveLength(1);
    expect([plan.joinEdited, plan.formulaEdited, plan.create, plan.remove, plan.rename]).toEqual([[], [], [], [], []]);
    const side = (document: unknown) => ({ document, rejected: [] });
    expect(structureChanges(side(before), side(after), [])).toEqual([]);
  });
});

describe('change history', () => {
  it.each([
    ['field', (d: any) => fieldOf(d)],
    ['metric', (d: any) => metricOf(d, 1)],
  ] as const)('names a changed number format of a %s', (kind, target) => {
    const before = stored();
    const set = withFormat(before, target, AMOUNT);
    const side = (doc: unknown) => ({ fragment: target(doc), row: null });
    expect(changedFields(kind, side(before), side(set))).toEqual(['number_format']);
    expect(changedFields(kind, side(set), side(withFormat(set, target, PERCENT)))).toEqual(['number_format']);
    expect(changedFields(kind, side(set), side(before))).toEqual(['number_format']);
  });
});

describe('reading and summaries', () => {
  it('reads a stored value in camel case, and an invalid one as none', () => {
    expect(readNumberFormat({ custom_extensions: [extension({ number_format: PERCENT })] })).toEqual({ kind: 'percent', percentScale: 'fraction', source: 'model' });
    expect(readNumberFormat({ custom_extensions: [extension({ number_format: { kind: 'money' } })] })).toBeNull();
    expect(readNumberFormat({ custom_extensions: [{ vendor_name: 'COMMON', data: 'not json' }] })).toBeNull();
    expect(readNumberFormat(undefined)).toBeNull();
  });

  it('is in the summary of a field and a metric only when set', () => {
    const doc = withFormat(stored(), (d) => fieldOf(d), AMOUNT);
    expect(summarizeFragment('field', fieldOf(doc)).numberFormat).toEqual({ ...AMOUNT, source: 'model' });
    expect(summarizeFragment('metric', metricOf(doc))).not.toHaveProperty('numberFormat');
  });
});

describe('the rules, on every write', () => {
  const BROKEN: Array<[string, unknown]> = [
    ['no kind', { decimals: 2 }],
    ['an unknown kind', { kind: 'money' }],
    ['not an object', 'amount'],
    ['decimals with a year', { kind: 'year', decimals: 0 }],
    ['decimals with a code', { kind: 'code', decimals: 0 }],
    ['decimals with a count', { kind: 'count', decimals: 0 }],
    ['too many decimals', { kind: 'number', decimals: 11 }],
    ['negative decimals', { kind: 'number', decimals: -1 }],
    ['a currency without amount', { kind: 'number', currency: 'USD' }],
    ['a currency of two letters', { kind: 'amount', currency: 'US' }],
    ['a percent without its scale', { kind: 'percent' }],
    ['a scale without percent', { kind: 'number', percent_scale: 'fraction' }],
    ['a unit kind without a unit', { kind: 'unit' }],
    ['a unit without the unit kind', { kind: 'number', unit: 'kg' }],
    ['a unit of 21 characters', { kind: 'unit', unit: 'x'.repeat(21) }],
    ['a unit over two lines', { kind: 'unit', unit: 'k\ng' }],
    ['another key', { kind: 'number', color: 'red' }],
  ];

  it.each(BROKEN)('refuses %s with a problem that points at the element', (_name, format) => {
    for (const [target, pointer] of [
      [(d: any) => fieldOf(d), '/semantic_model/0/datasets/1/fields/2/custom_extensions'],
      [(d: any) => metricOf(d), '/semantic_model/0/metrics/0/custom_extensions'],
    ] as const) {
      const result = validateAndFixModel(withFormat(stored(), target, format));
      expect(result.isValid).toBe(false);
      expect(result.fatalProblems).toEqual([{ pointer, message: expect.stringMatching(/^number_format: /) }]);
    }
  });

  it.each([AMOUNT, PERCENT, { kind: 'unit', unit: 'kg', decimals: 1 }, { kind: 'year' }, { kind: 'count' }])('accepts %j', (format) => {
    expect(validateAndFixModel(withFormat(stored(), (d) => fieldOf(d), format)).isValid).toBe(true);
  });

  it('refuses it from a fragment (create, replace, check) with MODEL_INVALID', () => {
    const fragment = { ...field('tax'), custom_extensions: [extension({ number_format: { kind: 'percent' } })] };
    const checked = checkCandidate(stored(), { kind: 'field', dataset: 'orders', fragment });
    expect(checked).toMatchObject({ valid: false, code: 'MODEL_INVALID' });
    expect(checked.problems.map((p) => p.pointer)).toEqual(['/custom_extensions']);
  });

  it('refuses it from a file (YAML and JSON import), pointing at the element', () => {
    const bad = withFormat(stored(), (d) => fieldOf(d), { kind: 'unit' });
    const check = checkDocument(parseImportDocument(JSON.stringify(bad), 'json'));
    expect(check.errors.map((e) => e.pointer)).toContain('/semantic_model/0/datasets/1/fields/2');
  });
});

describe('a person replaces an element', () => {
  it('sets and removes the format without resetting a check of what uses the field', () => {
    const before = stored();
    const set = withFormat(before, (d) => fieldOf(d, 'customer_id'), { kind: 'code' });
    for (const [from, to] of [[before, set], [set, before]]) {
      const plan = planElementReplace(from, 'field', 'orders.customer_id', fieldOf(to, 'customer_id'));
      expect(plan.dependents).toEqual([]);
    }
  });
});

describe('export and import', () => {
  const formatted = () => withFormat(withFormat(withFormat(stored(), (d) => fieldOf(d), AMOUNT), (d) => metricOf(d, 0), PERCENT), (d) => metricOf(d, 1), AMOUNT);
  const formats = (doc: any) => [fieldOf(doc), metricOf(doc, 0), metricOf(doc, 1)].map(readNumberFormat);

  it('keeps the formats through 0.1.1', () => {
    const doc = formatted();
    const back = checkDocument(parseImportDocument(JSON.stringify(doc), 'json'));
    expect(back.errors).toEqual([]);
    expect(formats(back.checked.document)).toEqual(formats(doc));
  });

  it('keeps the formats through 0.3', () => {
    const doc = formatted();
    const exported = JSON.parse(JSON.stringify(exportToOssie03(doc).document)) as Record<string, unknown>;
    expect(formats(importFromOssie03(exported).document)).toEqual(formats(doc));
    const read = readImportDocument(exported);
    expect(read.problems).toEqual([]);
    expect(formats(checkDocument(read.document!).checked.document)).toEqual(formats(doc));
  });
});

describe('regeneration', () => {
  const rows = (doc: unknown, reviewStatus: MergeRow['reviewStatus']): MergeRow[] =>
    extractElements(doc).map((e, i) => ({ id: `r${i}`, kind: e.kind, key: e.key, origin: 'generated', reviewStatus, editedByUser: false, inModel: true }));
  const base = () =>
    inlineKnectaDocument(withFormat(withFormat(stored(), (d) => fieldOf(d), AMOUNT), (d) => metricOf(d, 0), AMOUNT), { keepDisplayOnly: true }) as any;
  const run = (current: any, reviewStatus: MergeRow['reviewStatus'], generated: unknown) =>
    mergeRegeneration({ current, rows: rows(current, reviewStatus), generated, scope: { datasets: ['orders'], includeMetrics: true } });
  /** What a run without formats makes of the stored model. */
  const unformatted = () => inlineKnectaDocument(stored()) as any;

  it('keeps the base a format through the inline shape', () => {
    expect(readNumberFormat(fieldOf(base()))).toMatchObject(AMOUNT);
    expect(readNumberFormat(metricOf(base()))).toMatchObject(AMOUNT);
  });

  it.each(['accepted', 'needs_review'] as const)('keeps the stated format of %s elements and offers no version that differs only in it', (status) => {
    const merged = run(base(), status, unformatted());
    expect(merged.proposals).toEqual([]);
    expect(readNumberFormat(fieldOf(merged.document))).toMatchObject(AMOUNT);
    expect(readNumberFormat(metricOf(merged.document))).toMatchObject(AMOUNT);
  });

  it("takes the run's format only for an element that has none, and keeps the stated one over another", () => {
    const generated = withFormat(withFormat(unformatted(), (d) => fieldOf(d), PERCENT), (d) => fieldOf(d, 'order_id'), { kind: 'code' });
    const merged = run(base(), 'needs_review', generated);
    expect(readNumberFormat(fieldOf(merged.document))).toMatchObject({ kind: 'amount' });
    expect(readNumberFormat(fieldOf(merged.document, 'order_id'))).toMatchObject({ kind: 'code' });
  });

  it('keeps the current format when a waiting version is applied', () => {
    const current = base();
    const next = replaceElementFragment(current, 'field', 'orders.amount', { ...fieldOf(unformatted()), description: 'New' });
    expect(readNumberFormat(fieldOf(next))).toMatchObject(AMOUNT);
    expect(fieldOf(next).description).toBe('New');
  });
});
