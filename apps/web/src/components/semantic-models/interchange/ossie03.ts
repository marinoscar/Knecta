/**
 * Words for what an import of an Ossie 0.3 document leaves out (#768), and
 * whether a text is such a document. The codes are those of the API's
 * `ossie-03/import-0.3.ts`; an unknown one gets a plain fallback. Pure.
 */
import type { LossyMapping } from '../../../services/semanticModelInterchange';

const PROPERTY: Record<string, string> = {
  datatype: 'type',
  default_aggregation: 'default aggregation',
  cardinality: 'cardinality',
};

/** One sentence per code. Those that use `detail` get one group per dialect, vendor or property. */
const SENTENCES: Record<string, string | ((detail: string | undefined) => string)> = {
  dialect_dropped: (d) => `Expressions in ${d ? `the ${d} dialect` : 'a dialect'}, which Ossie 0.1.1 does not have. The other expressions of the element are kept.`,
  ansi_sql_dialect_dropped: 'A second ANSI SQL expression. The one in "sql" is kept.',
  vendor_extension_dropped: (d) => `Extensions of ${d ? `the vendor ${d}` : 'a vendor'}, which Ossie 0.1.1 does not have.`,
  label_dropped: 'A second label. The display name is kept.',
  datatype_opaque: 'The type "Opaque", which names no type. The field is stored without one.',
  metric_datatype_dropped: 'The type of a metric.',
  extension_value_kept: (d) => `A ${PROPERTY[d ?? ''] ?? 'value'} that differs from the one in the document's Knecta extension. The one in the extension is kept.`,
  dataset_metric_dropped: 'Metrics of a dataset. Only metrics of the whole model are stored.',
  metric_agg_dropped: 'Metrics that use another metric with AGG(...). The whole metric is left out.',
  hidden_dropped: 'The "hidden" mark. The element is stored and shown.',
  group_labels_dropped: 'Group labels.',
  desired_direction_dropped: 'The desired direction of a metric.',
  default_time_granularity_dropped: 'The default time granularity.',
};

export interface LeftOutGroup {
  sentence: string;
  /** Element keys, each once. */
  names: string[];
}

/** What is left out, by reason, in the order of the document. */
export function leftOutGroups(lossy: readonly LossyMapping[]): LeftOutGroup[] {
  const groups = new Map<string, { sentence: string; names: Set<string> }>();
  for (const { code, detail, element } of lossy) {
    const words = Object.keys(SENTENCES).includes(code) ? SENTENCES[code] : 'Other details that Ossie 0.1.1 has no place for.';
    const sentence = typeof words === 'string' ? words : words(detail);
    const group = groups.get(sentence) ?? { sentence, names: new Set<string>() };
    group.names.add(element?.key ?? 'The model itself');
    groups.set(sentence, group);
  }
  return [...groups.values()].map((g) => ({ sentence: g.sentence, names: [...g.names] }));
}

/** Whether a text says at its root that it is Ossie 0.3; false when it cannot be told. */
export function isOssie03Text(text: string): boolean {
  if (text.trimStart().startsWith('{')) {
    try {
      return /^0\.3(\.|$)/.test(String((JSON.parse(text) as { version?: unknown }).version));
    } catch {
      return false;
    }
  }
  return /^(["']?)version\1[ \t]*:[ \t]*["']?0\.3(\.|["'\s]|$)/m.test(text);
}
