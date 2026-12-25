import * as yaml from 'js-yaml';
import type { OSIDataset } from '../../../semantic-models/agent/osi/types';
import {
  capitalize,
  dimensionFields,
  type FieldNames,
  humanize,
  metricDatasets,
  metricLabel,
  questionLabel,
} from '../../../ontologies/suggestions/dimensions';
import type { DimensionField } from '../../../ontologies/suggestions/dimensions';
import { compileDenyPatterns } from '../../../ontologies/value-index/deny-patterns';
import type { Evidence } from '../evidence/types';
import type { PeriodCoverage, StepResultData } from '../types';
import { addDays, addMonths, endOf, startOf, type DateUnit } from '../utils/date-expression';
import { placeholderToNull } from '../utils/placeholder-text';

/**
 * Follow-up questions under a data answer (DA4.22, #356). Pure: no I/O, no
 * model call, no logging (a follow-up can hold a value of a result row the
 * user already saw).
 *
 * Every follow-up is built from names in the answer's evidence receipt and
 * the context pack (dataset YAML):
 * - `drill`: the same measure by another dimension of a dataset the answer read;
 * - `compare`: the same measure for the previous period, only when the time
 *   window is a resolved period (a year, a quarter, a month or a date range);
 * - `detail`: the top row of a grouped result filtered on its own, only when
 *   the grouping field is not sensitive (value-index deny patterns); the
 *   value comes from the result row already shown.
 * A kind that cannot be built is omitted; an empty list is valid.
 *
 * When the data has nothing for the period (#855), the one follow-up is the
 * same question for the latest full period the data has (`compare`): the
 * person decides to look at another period, the agent never does.
 *
 * Spec: docs/specs/DATA_AGENT.md, "Suggested questions".
 */

export type FollowUpKind = 'drill' | 'compare' | 'detail';

export interface FollowUp {
  text: string;
  kind: FollowUpKind;
}

export const MAX_FOLLOW_UPS = 3;

/** Longest grouping value used in a `detail` follow-up. */
const MAX_DETAIL_VALUE_LENGTH = 80;

export interface BuildFollowUpsInput {
  evidence: Pick<Evidence, 'metrics' | 'datasets' | 'grain' | 'timeWindow' | 'queries'> | null | undefined;
  /** Context pack datasets (name and YAML, the OSI dataset). */
  packDatasets: ReadonlyArray<{ name: string; yaml: string }> | null | undefined;
  /** Result rows per step id (the run's `resultData`). */
  resultData?: Record<number, StepResultData> | null;
  /** Value-index deny patterns: a matching field is never a dimension or a `detail` filter. */
  denyPatterns?: ReadonlyArray<string>;
  /** Period coverage of the answer, and the UTC date of the run (#855). */
  periodCoverage?: PeriodCoverage | null;
  today?: string;
  /** Display names the business model gives to fields (#856). */
  fieldNames?: FieldNames;
}

const lower = (s: string) => s.toLowerCase();

function parseDataset(text: string): OSIDataset | null {
  try {
    const doc = yaml.load(text) as OSIDataset | null;
    return doc && typeof doc === 'object' && typeof doc.name === 'string' ? doc : null;
  } catch {
    return null;
  }
}

/** `dataset.field` entries of the grain; empty for none or a single total. */
function grainColumns(grain: string | null | undefined): Array<{ dataset: string; field: string }> {
  if (!grain || grain === 'single total') return [];
  return grain
    .split(',')
    .map((g) => g.trim())
    .map((g) => {
      const i = g.lastIndexOf('.');
      return i > 0 ? { dataset: g.slice(0, i), field: g.slice(i + 1) } : { dataset: '', field: g };
    })
    .filter((g) => /^[A-Za-z_][A-Za-z0-9_$]*$/.test(g.field));
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const lastDayOfMonth = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

/**
 * The period before a resolved time window, or null when the window is not
 * a resolved period ("last 30 days", "since 2023", none).
 */
export function previousPeriod(timeWindow: string | null | undefined): string | null {
  const tw = (timeWindow ?? '').trim();
  if (!tw || tw.length > 120) return null;

  // A date range: whole months shift by their month count, otherwise by their length in days
  const range = tw.match(/(\d{4})-(\d{2})-(\d{2})\s*(?:to|through|until|thru|and|–|—|-)\s*(\d{4})-(\d{2})-(\d{2})/i);
  if (range) {
    const [y1, m1, d1, y2, m2, d2] = range.slice(1).map(Number);
    const start = new Date(Date.UTC(y1, m1 - 1, d1));
    const end = new Date(Date.UTC(y2, m2 - 1, d2));
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return null;
    if (start.getUTCMonth() !== m1 - 1 || end.getUTCMonth() !== m2 - 1) return null;
    if (d1 === 1 && d2 === lastDayOfMonth(y2, m2 - 1)) {
      const months = (y2 - y1) * 12 + (m2 - m1) + 1;
      const ps = new Date(Date.UTC(y1, m1 - 1 - months, 1));
      const pe = new Date(Date.UTC(y1, m1 - 1, 0));
      return `${iso(ps)} to ${iso(pe)}`;
    }
    const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
    const pe = new Date(start.getTime() - 86_400_000);
    const ps = new Date(pe.getTime() - (days - 1) * 86_400_000);
    return `${iso(ps)} to ${iso(pe)}`;
  }

  // Relative or open windows are not a resolved period
  if (/\b(last|past|previous|since|before|after|until|through|to date|ytd|mtd|qtd|rolling|trailing|recent)\b/i.test(tw)) return null;

  const qFirst = tw.match(/\bQ([1-4])\s*(?:of\s+)?(\d{4})\b/i);
  const yFirst = qFirst ? null : tw.match(/\b(\d{4})\s*-?\s*Q([1-4])\b/i);
  if (qFirst || yFirst) {
    const q = Number(qFirst ? qFirst[1] : yFirst![2]);
    const y = Number(qFirst ? qFirst[2] : yFirst![1]);
    return q === 1 ? `Q4 ${y - 1}` : `Q${q - 1} ${y}`;
  }

  const month = tw.match(new RegExp(`\\b(${MONTHS.join('|')})\\s+(\\d{4})\\b`, 'i'));
  if (month) {
    const m = MONTHS.indexOf(lower(month[1]));
    const y = Number(month[2]);
    const pm = m === 0 ? 11 : m - 1;
    return `${capitalize(MONTHS[pm])} ${m === 0 ? y - 1 : y}`;
  }

  // One calendar year and no other number: "2024", "calendar year 2024"
  const years = tw.match(/\b\d{4}\b/g) ?? [];
  const digits = tw.match(/\d+/g) ?? [];
  if (years.length === 1 && digits.length === 1 && !/\b(month|week|day|quarter|half|h[12])\b/i.test(tw)) {
    const y = Number(years[0]);
    if (y >= 1900 && y <= 2200) return tw.replace(years[0], String(y - 1));
  }
  return null;
}

/**
 * The latest period of the same length that the data has in full, named the
 * way a person names it, or null when there is none (#855). `max` later than
 * today counts as today.
 */
export function latestFullPeriod(coverage: PeriodCoverage | null | undefined, today: string): string | null {
  for (const { overlap, requested, covered } of coverage?.filters ?? []) {
    if (overlap !== 'none' || !requested.from || !requested.to || !covered.max) continue;
    const { from, to } = requested;
    const last = covered.max < today ? covered.max : today;
    const from0 = startOf('month', from);
    const wholeMonths = from === from0 && to === endOf('month', to);
    const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
    let start: string;
    let end: string;
    let text: string;
    if (wholeMonths) {
      const unit: DateUnit = months === 12 && from === startOf('year', from) ? 'year' : months === 3 && from === startOf('quarter', from) ? 'quarter' : 'month';
      // The unit that holds the last day counts only when the data reaches its end
      end = endOf(unit, last) === last ? last : addDays(startOf(unit, last), -1);
      start = addMonths(startOf('month', end), 1 - months) ?? end;
      const [year, month] = [end.slice(0, 4), Number(end.slice(5, 7))];
      text =
        unit === 'year' ? year : unit === 'quarter' ? `Q${month / 3} ${year}` : months === 1 ? `${capitalize(MONTHS[month - 1])} ${year}` : `${start} to ${end}`;
    } else {
      end = last;
      start = addDays(last, -Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000));
      text = start === end ? end : `${start} to ${end}`;
    }
    if (!covered.min || start >= covered.min) return text;
  }
  return null;
}

/** The result rows of the answer's last statement (`step-<id>`), or null. */
function lastResult(input: BuildFollowUpsInput): StepResultData | null {
  const queries = input.evidence?.queries ?? [];
  const id = Number((queries[queries.length - 1]?.queryId ?? '').replace(/^step-/, ''));
  if (!Number.isFinite(id)) return null;
  return input.resultData?.[id] ?? null;
}

/** A grouping value fit for a question: text or a number, one line, not too long. */
function detailValue(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v || v.length > MAX_DETAIL_VALUE_LENGTH || /[\r\n"]/.test(v)) return null;
  return v;
}

export function buildFollowUps(input: BuildFollowUpsInput): FollowUp[] {
  const evidence = input.evidence;
  if (!evidence || evidence.queries.length === 0) return [];
  if (input.periodCoverage?.overlap === 'none') {
    const period = input.today ? latestFullPeriod(input.periodCoverage, input.today) : null;
    return period ? [{ text: `Show the same for ${period}`, kind: 'compare' }] : [];
  }
  // The measure: a pack metric the answer used (applied as defined first)
  const metric = [...evidence.metrics].sort((a, b) => (a.usage === b.usage ? 0 : a.usage === 'verbatim' ? -1 : 1))[0];
  if (!metric) return [];
  const measure = capitalize(metricLabel(metric.name));

  const deny = compileDenyPatterns(input.denyPatterns);
  const yamlByName = new Map((input.packDatasets ?? []).map((d) => [lower(d.name), d.yaml]));
  const datasets: OSIDataset[] = [];
  for (const name of evidence.datasets) {
    const text = yamlByName.get(lower(name));
    const ds = text ? parseDataset(text) : null;
    if (ds) datasets.push(ds);
  }
  // #856: a generic field, or one of another dataset than the measure's, is named with its dataset
  const measured = metricDatasets(metric.expression ?? '', datasets.map((d) => d.name));
  const labelOf = (dataset: string, field: string): string => {
    const ds = datasets.find((d) => lower(d.name) === lower(dataset));
    const f = ds?.fields?.find((x) => lower(x.name) === lower(field));
    if (!ds || !f) return humanize(field);
    return questionLabel(ds, f, { otherDataset: measured.length > 0 && !measured.includes(ds.name), names: input.fieldNames });
  };

  const grain = grainColumns(evidence.grain);
  const inGrain = (d: DimensionField) => grain.some((g) => lower(g.field) === lower(d.field) && (!g.dataset || lower(g.dataset) === lower(d.dataset)));
  const others = datasets
    .flatMap((ds) => dimensionFields(ds, deny))
    .map((d, i) => ({ d, i }))
    .sort((a, b) => a.d.rank - b.d.rank || a.i - b.i)
    .map((x) => x.d)
    .filter((d) => !inGrain(d));
  // The evidence of an older answer can still hold a placeholder (#952)
  const window = placeholderToNull(evidence.timeWindow)?.trim() ?? null;
  const forWindow = window ? ` for ${window}` : '';

  const out: FollowUp[] = [];
  const push = (text: string, kind: FollowUpKind) => {
    if (out.length >= MAX_FOLLOW_UPS || out.some((f) => lower(f.text) === lower(text))) return;
    out.push({ text, kind });
  };

  // drill: the same measure by another dimension of a dataset already used
  const drill = others[0];
  const drillLabel = drill ? labelOf(drill.dataset, drill.field) : null;
  if (drillLabel) push(`${measure} by ${drillLabel}${forWindow}`, 'drill');

  // compare: the same question for the previous period
  const previous = previousPeriod(window);
  if (previous) {
    const by = grain.length > 0 ? ` by ${grain.map((g) => labelOf(g.dataset, g.field)).join(' and ')}` : '';
    push(`${measure}${by} for ${previous}`, 'compare');
  }

  // detail: the top row of a one-column grouping, on its own
  if (grain.length === 1 && !deny.name(grain[0].field)) {
    const result = lastResult(input);
    const col = result ? result.columns.findIndex((c) => lower(c) === lower(grain[0].field)) : -1;
    const value = result && col >= 0 && result.rows.length > 0 ? detailValue(result.rows[0]?.[col]) : null;
    if (value) {
      const by = drillLabel ? ` by ${drillLabel}` : '';
      push(`${measure} for ${labelOf(grain[0].dataset, grain[0].field)} "${value}"${by}${forWindow}`, 'detail');
    }
  }
  return out;
}
