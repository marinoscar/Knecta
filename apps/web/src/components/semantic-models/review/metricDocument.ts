/**
 * A metric of a semantic model as its Ossie fragment: find it in the stored
 * document by its element key, read the values the editor's form shows, and
 * write one value back. The form and the YAML tab share one fragment (#625),
 * so a form edit touches only what the person changed. Pure.
 *
 * Keys: `metric_name` (model metric, `semantic_model[0].metrics`) or
 * `dataset::metric_name` (`semantic_model[0].datasets[].metrics`, older models).
 */
import type { Fragment } from '../../../services/semanticModelAuthoring';
import { storedNumberFormat, type StoredNumberFormat } from '../authoring/numberFormatValue';
import { knectaValue, setKnectaValue } from './datasetDocument';

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the form of a metric edits. */
export interface MetricValues {
  name: string;
  /** Display name: the Knecta extension value `label`, as the 0.1.1 metric has no key for it. */
  label: string;
  expression: string;
  description: string;
  /** The business question: the first of `ai_context.examples`. */
  question: string;
  synonyms: string[];
  /** The Knecta extension value `number_format`; null is "Automatic". */
  numberFormat: StoredNumberFormat | null;
}

function definition(doc: unknown): Obj | null {
  if (!isObj(doc) || !Array.isArray(doc.semantic_model)) return null;
  const def = doc.semantic_model[0];
  return isObj(def) ? def : null;
}

function listFor(def: Obj, key: string): { list: Obj[]; name: string } | null {
  const at = key.indexOf('::');
  if (at < 0) return Array.isArray(def.metrics) ? { list: def.metrics, name: key } : null;
  const dataset = key.slice(0, at);
  const ds = Array.isArray(def.datasets) ? def.datasets.find((d: unknown) => isObj(d) && d.name === dataset) : null;
  return isObj(ds) && Array.isArray(ds.metrics) ? { list: ds.metrics, name: key.slice(at + 2) } : null;
}

/** The metric's own Ossie object in the document, or null when it is not in it (a rejected proposal). */
export function findMetric(doc: unknown, key: string): Obj | null {
  const def = definition(doc);
  if (!def) return null;
  const at = listFor(def, key);
  const m = at?.list.find((x) => isObj(x) && x.name === at.name);
  return isObj(m) ? m : null;
}

/** The dialect entry the API reads: ANSI_SQL, else the first. -1 when there is none. */
function dialectIndex(dialects: unknown[]): number {
  const ansi = dialects.findIndex((x) => isObj(x) && x.dialect === 'ANSI_SQL');
  return ansi >= 0 ? ansi : dialects.length > 0 ? 0 : -1;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const dialectsOf = (metric: Obj): unknown[] => (isObj(metric.expression) && Array.isArray(metric.expression.dialects) ? metric.expression.dialects : []);

/** What a new metric starts from. */
export const NEW_METRIC: Fragment = { name: '', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: '' }] } };

/** The form's values. Tolerant: the YAML tab can hold any shape. */
export function metricValues(metric: Fragment): MetricValues {
  const ctx: Obj = isObj(metric.ai_context) ? metric.ai_context : {};
  const dialects = dialectsOf(metric);
  const d = dialects[dialectIndex(dialects)];
  return {
    name: text(metric.name),
    label: text(knectaValue(metric, 'label')),
    expression: isObj(d) ? text(d.expression) : '',
    description: text(metric.description),
    question: Array.isArray(ctx.examples) ? text(ctx.examples[0]) : '',
    synonyms: Array.isArray(ctx.synonyms) ? ctx.synonyms.filter((s: unknown): s is string => typeof s === 'string') : [],
    numberFormat: storedNumberFormat(knectaValue(metric, 'number_format')),
  };
}

/** Sets one key of `ai_context`, or removes it with undefined. A string `ai_context` is kept as its `instructions`. */
function setAiContext(metric: Obj, key: string, value: unknown[] | undefined): void {
  const ctx: Obj = isObj(metric.ai_context) ? metric.ai_context : text(metric.ai_context).trim() ? { instructions: metric.ai_context } : {};
  if (value && value.length > 0) ctx[key] = value;
  else delete ctx[key];
  if (Object.keys(ctx).length > 0) metric.ai_context = ctx;
  else delete metric.ai_context;
}

/** A copy of the fragment with one value changed, exactly as typed. An empty optional value removes its key. */
export function withMetricValue<K extends keyof MetricValues>(metric: Fragment, key: K, value: MetricValues[K]): Fragment {
  const next = JSON.parse(JSON.stringify(metric)) as Obj;
  switch (key) {
    case 'numberFormat':
      setKnectaValue(next, 'number_format', value ?? undefined);
      break;
    case 'name':
      next.name = value;
      break;
    case 'label':
      setKnectaValue(next, 'label', value === '' ? undefined : value);
      delete next.label;
      break;
    case 'expression': {
      const dialects = dialectsOf(next);
      const at = dialectIndex(dialects);
      if (at < 0) next.expression = { dialects: [{ dialect: 'ANSI_SQL', expression: value }] };
      else dialects[at] = { ...(dialects[at] as Obj), expression: value };
      break;
    }
    case 'description':
      if (value === '') delete next.description;
      else next.description = value;
      break;
    case 'question': {
      const rest = isObj(next.ai_context) && Array.isArray(next.ai_context.examples) ? next.ai_context.examples.slice(1) : [];
      // An emptied question keeps its place while more examples follow, or the next one would jump into the field
      setAiContext(next, 'examples', value === '' && rest.length === 0 ? undefined : [value, ...rest]);
      break;
    }
    case 'synonyms':
      setAiContext(next, 'synonyms', value as string[]);
      break;
  }
  return next;
}

/** A text value as it is stored: without spaces around it, and without an emptied question. Same object when nothing changes. */
export function tidyMetricValue(metric: Fragment, key: Exclude<keyof MetricValues, 'synonyms' | 'numberFormat'>): Fragment {
  const value = metricValues(metric)[key];
  if (key === 'question' && value.trim() === '') {
    const examples = isObj(metric.ai_context) && Array.isArray(metric.ai_context.examples) ? metric.ai_context.examples : [];
    if (examples.length === 0) return metric;
    const next = JSON.parse(JSON.stringify(metric)) as Obj;
    setAiContext(next, 'examples', examples.slice(1));
    return next;
  }
  return value === value.trim() ? metric : withMetricValue(metric, key, value.trim());
}

/** The metric as it is checked and stored: its formula without the spaces around it. */
export const prepareMetric = (metric: Fragment): Fragment => tidyMetricValue(metric, 'expression');

/** Adds synonyms the list does not hold yet, whatever their letter case. */
export function mergeSynonyms(current: string[], added: string[]): string[] {
  const next = [...current];
  for (const s of added.map((a) => a.trim())) if (s && !next.some((x) => x.toLowerCase() === s.toLowerCase())) next.push(s);
  return next;
}

/** Whether an AI draft would replace something written: the display name, a formula in any dialect, the description or the question. */
export function hasDraftedValues(metric: Fragment): boolean {
  const v = metricValues(metric);
  const formulas = dialectsOf(metric).map((d) => (isObj(d) ? text(d.expression) : ''));
  return [v.label, v.description, v.question, ...formulas].some((s) => s.trim() !== '');
}

/**
 * An AI draft with the name, synonyms and number format the person already had. The API adds
 * a number to a name that is taken and cuts a long synonym list; the person is
 * told that both stay, and a taken name is reported on save.
 */
export function keepOwnValues(drafted: Fragment, own: Fragment): Fragment {
  const mine = metricValues(own);
  let next = drafted;
  if (mine.name.trim() !== '') next = withMetricValue(next, 'name', mine.name);
  if (mine.numberFormat) next = withMetricValue(next, 'numberFormat', mine.numberFormat);
  if (mine.synonyms.length > 0) next = withMetricValue(next, 'synonyms', mergeSynonyms(mine.synonyms, metricValues(drafted).synonyms));
  return next;
}

/** A field a formula can use. */
export interface FormulaField {
  dataset: string;
  field: string;
  label: string;
  /** `dataset.field` as written in a formula, quoted where the name needs it. */
  reference: string;
}

const identifier = (name: string): string => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`);

/** Every field of the model, dataset by dataset. */
export function formulaFields(doc: unknown): FormulaField[] {
  const datasets: unknown = definition(doc)?.datasets;
  const out: FormulaField[] = [];
  for (const d of Array.isArray(datasets) ? datasets : []) {
    if (!isObj(d) || typeof d.name !== 'string') continue;
    for (const f of Array.isArray(d.fields) ? d.fields : []) {
      if (!isObj(f) || typeof f.name !== 'string') continue;
      out.push({ dataset: d.name, field: f.name, label: text(knectaValue(f, 'label')), reference: `${identifier(d.name)}.${identifier(f.name)}` });
    }
  }
  return out;
}

/** The names of the model's datasets. */
export function datasetNames(doc: unknown): string[] {
  const datasets: unknown = definition(doc)?.datasets;
  return Array.isArray(datasets) ? datasets.flatMap((d) => (isObj(d) && typeof d.name === 'string' ? [d.name] : [])) : [];
}
