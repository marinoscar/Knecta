/**
 * Prompt of the relationship draft. It has its own builder: the generation
 * prompt picks among candidates that code computed from table profiles, and a
 * dataset made by hand has none. This one is given the fields, keys and data
 * types of the datasets, and profile counts where they are stored; never a
 * sample value. Pure.
 */
import { contextBlock, type PromptContext } from '../../context/context-block';
import type { DraftMode } from '../draft-types';

export interface RelationshipPromptField {
  name: string;
  dataType?: string;
  isPrimaryKey: boolean;
  isUnique: boolean;
  distinctCount?: number | null;
  emptyShare?: number | null;
  description?: string;
}

export interface RelationshipPromptDataset {
  name: string;
  /** Its connection and engine, when the model has several. */
  connection?: string;
  label?: string;
  description?: string;
  primaryKey: string[];
  uniqueKeys: string[][];
  rowCountEstimate?: number | null;
  fields: RelationshipPromptField[];
}

export interface RelationshipPromptJoin {
  from: string;
  fromColumns: string[];
  to: string;
  toColumns: string[];
}

export interface RelationshipDraftPromptParams {
  modelName: string;
  datasets: RelationshipPromptDataset[];
  /** Two names: one relationship between them. One name: candidates that touch it. */
  scope: { pair: [string, string] } | { anchor: string };
  max: number;
  /** Relationships that must not be proposed again. */
  known: RelationshipPromptJoin[];
  /** The relationship in the editor, when there is one. */
  form: { name: string; join: RelationshipPromptJoin | null; description: string };
  mode: DraftMode;
  context: PromptContext;
  request: string;
}

export function formatRelationshipDataset(d: RelationshipPromptDataset): string {
  const head = [
    `### ${d.name}${d.label && d.label !== d.name ? ` (${d.label})` : ''}`,
    d.connection ? `Connection: ${d.connection}` : '',
    d.description ? d.description.slice(0, 400) : '',
    `Primary key: ${d.primaryKey.length > 0 ? d.primaryKey.join(', ') : 'none declared'}`,
    d.uniqueKeys.length > 0 ? `Unique keys: ${d.uniqueKeys.map((k) => k.join(' + ')).join('; ')}` : '',
    typeof d.rowCountEstimate === 'number' ? `Estimated rows: ${d.rowCountEstimate}` : '',
  ].filter(Boolean);
  const fields = d.fields.map((f) => {
    const facts = [
      f.dataType || 'unknown type',
      f.isPrimaryKey ? 'primary key' : '',
      f.isUnique && !f.isPrimaryKey ? 'unique' : '',
      typeof f.distinctCount === 'number' ? `${f.distinctCount} distinct` : '',
      typeof f.emptyShare === 'number' && f.emptyShare > 0 ? `${Math.round(f.emptyShare * 1000) / 10}% empty` : '',
    ].filter(Boolean);
    return `- ${f.name}: ${facts.join(', ')}${f.description ? ` - ${f.description.slice(0, 120)}` : ''}`;
  });
  return [...head, ...fields].join('\n');
}

function formatJoin(j: RelationshipPromptJoin): string {
  return `${j.from}.(${j.fromColumns.join(', ')}) -> ${j.to}.(${j.toColumns.join(', ')})`;
}

export function buildRelationshipDraftPrompt(p: RelationshipDraftPromptParams): string {
  const ask =
    'pair' in p.scope
      ? `Propose the one relationship that joins "${p.scope.pair[0]}" and "${p.scope.pair[1]}".`
      : `Propose up to ${p.max} relationships that join "${p.scope.anchor}" to another dataset below, the most certain first.`;
  const form = [
    p.form.name && `- name: ${p.form.name}`,
    p.form.join && `- join: ${formatJoin(p.form.join)}`,
    p.form.description && `- description: ${p.form.description}`,
  ].filter(Boolean);
  return `${contextBlock(p.context)}You propose relationships (joins) between the datasets of the semantic model "${p.modelName}". A person reviews each one, and a check on the data follows.

${ask} An empty list is a valid answer when no fields support a join.

## Datasets
${p.datasets.map(formatRelationshipDataset).join('\n\n')}

## Relationships that exist already (never propose them again)
${p.known.length > 0 ? p.known.map((j) => `- ${formatJoin(j)}`).join('\n') : 'None.'}
${form.length > 0 ? `\n## The relationship in the editor now\n${form.join('\n')}\n` : ''}${p.request ? `\n## What the person asks\n${p.request}\n` : ''}
## Rules
1. Use dataset and field names exactly as listed. Never invent one.
2. "from" is the side with many rows (it holds the foreign key); "to" is the side where the columns identify one row.
3. "from_columns" and "to_columns" pair up by position. Use every column of a composite key.
4. Join only fields that hold the same thing and have compatible data types. A shared generic name (id, name, status, created_at) is not evidence on its own.
5. "cardinality" is "many_to_one", or "one_to_one" when the columns identify one row on both sides.
6. "description" is one or two plain sentences on what the join means, for example "Each return belongs to one order."
7. "reason" is one short sentence: the evidence in the names, keys, types or counts above.
8. ${p.mode === 'creative' ? 'A plausible join that the names only hint at is welcome; say in "reason" that it is a guess.' : 'Propose only joins that the names, keys and types support.'}

## Output
A JSON object: {"relationships": [{"from", "from_columns" (list), "to", "to_columns" (list), "cardinality", "description", "reason"}]}`;
}
