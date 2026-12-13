/**
 * Texts embedded for ontology retrieval (DA2.6, epic #108 section 6.6).
 *
 * Each text is short and names the object the way a question would: one
 * embedding per Dataset, Field and Metric node, so a question about a single
 * column of a wide table still finds that column.
 */

function clean(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function synonymsPart(synonyms: string[] | null | undefined): string {
  const list = (synonyms ?? []).map(clean).filter(Boolean);
  return list.length > 0 ? ` Synonyms: ${list.join(', ')}.` : '';
}

function withPeriod(text: string): string {
  return text && !/[.!?]$/.test(text) ? `${text}.` : text;
}

/** `<name> (<label>): <description>. Synonyms: …` */
export function datasetEmbeddingText(d: {
  name: string;
  label?: string | null;
  description?: string | null;
  synonyms?: string[] | null;
}): string {
  const name = clean(d.name);
  const label = clean(d.label);
  const head = label && label.toLowerCase() !== name.toLowerCase() ? `${name} (${label})` : name;
  const description = withPeriod(clean(d.description));
  return `${head}${description ? `: ${description}` : ''}${synonymsPart(d.synonyms)}`.trim();
}

/** `<dataset label or name> . <field label or name>: <description>. Synonyms: …` */
export function fieldEmbeddingText(f: {
  datasetName: string;
  datasetLabel?: string | null;
  name: string;
  label?: string | null;
  description?: string | null;
  synonyms?: string[] | null;
}): string {
  const dataset = clean(f.datasetLabel) || clean(f.datasetName);
  const field = clean(f.label) || clean(f.name);
  const description = withPeriod(clean(f.description));
  return `${dataset} . ${field}${description ? `: ${description}` : ''}${synonymsPart(f.synonyms)}`.trim();
}

/** `<name>: <description>. Synonyms: …` */
export function metricEmbeddingText(m: {
  name: string;
  description?: string | null;
  synonyms?: string[] | null;
}): string {
  const description = withPeriod(clean(m.description));
  return `${clean(m.name)}${description ? `: ${description}` : ''}${synonymsPart(m.synonyms)}`.trim();
}
