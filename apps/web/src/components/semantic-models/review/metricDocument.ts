/**
 * A metric inside the Ossie document of a semantic model: find it by its
 * element key and write an edit into a copy. Pure. The API validates and
 * stores the edited document (`PATCH /semantic-models/:id` with `If-Match`).
 *
 * Keys: `metric_name` (model metric, `semantic_model[0].metrics`) or
 * `dataset::metric_name` (`semantic_model[0].datasets[].metrics`).
 */

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface MetricEdit {
  name: string;
  expression: string;
  description: string;
  question: string;
  synonyms: string[];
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

/** The first expression of a metric (ANSI_SQL first, as the API reads it). */
export function metricExpression(metric: Obj | null): string {
  const dialects = isObj(metric?.expression) && Array.isArray(metric!.expression.dialects) ? metric!.expression.dialects : [];
  const d = dialects.find((x: unknown) => isObj(x) && x.dialect === 'ANSI_SQL') ?? dialects[0];
  return isObj(d) && typeof d.expression === 'string' ? d.expression : '';
}

/** The form's starting values for a metric of the document. */
export function metricEditValues(metric: Obj | null, fallbackName: string): MetricEdit {
  const ctx = isObj(metric?.ai_context) ? metric!.ai_context : {};
  const examples = Array.isArray(ctx.examples) ? ctx.examples : [];
  return {
    name: typeof metric?.name === 'string' ? metric.name : fallbackName,
    expression: metricExpression(metric),
    description: typeof metric?.description === 'string' ? metric.description : '',
    question: typeof examples[0] === 'string' ? examples[0] : '',
    synonyms: Array.isArray(ctx.synonyms) ? ctx.synonyms.filter((s: unknown): s is string => typeof s === 'string') : [],
  };
}

/**
 * A copy of the document with the metric changed. The question is the first
 * entry of `ai_context.examples` and the synonyms `ai_context.synonyms`
 * (SMQ.8); a string `ai_context` is kept as its `instructions`. Other
 * properties of the metric stay as they were. Throws when the metric is not
 * in the document.
 */
export function applyMetricEdit(doc: unknown, key: string, edit: MetricEdit): Obj {
  const copy = JSON.parse(JSON.stringify(doc)) as Obj;
  const def = definition(copy);
  const at = def ? listFor(def, key) : null;
  const index = at ? at.list.findIndex((x) => isObj(x) && x.name === at.name) : -1;
  if (!at || index < 0) throw new Error(`Metric ${key} is not in the model`);
  const metric = at.list[index] as Obj;

  metric.name = edit.name.trim();
  const dialects = isObj(metric.expression) && Array.isArray(metric.expression.dialects) ? metric.expression.dialects : [];
  const d = dialects.findIndex((x: unknown) => isObj(x) && x.dialect === 'ANSI_SQL');
  const target = d >= 0 ? d : 0;
  if (dialects.length === 0) metric.expression = { dialects: [{ dialect: 'ANSI_SQL', expression: edit.expression }] };
  else dialects[target] = { ...dialects[target], expression: edit.expression };

  if (edit.description.trim()) metric.description = edit.description;
  else delete metric.description;

  const ctx: Obj = isObj(metric.ai_context)
    ? { ...metric.ai_context }
    : typeof metric.ai_context === 'string' && metric.ai_context.trim()
      ? { instructions: metric.ai_context }
      : {};
  const rest = Array.isArray(ctx.examples) ? ctx.examples.slice(1) : [];
  const question = edit.question.trim();
  const examples = question ? [question, ...rest] : rest;
  if (examples.length > 0) ctx.examples = examples;
  else delete ctx.examples;
  const synonyms = edit.synonyms.map((s) => s.trim()).filter(Boolean);
  if (synonyms.length > 0) ctx.synonyms = synonyms;
  else delete ctx.synonyms;
  if (Object.keys(ctx).length > 0) metric.ai_context = ctx;
  else delete metric.ai_context;

  return copy;
}
