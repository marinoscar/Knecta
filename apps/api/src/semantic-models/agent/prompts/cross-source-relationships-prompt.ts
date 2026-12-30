/**
 * The one model call of the step for relationships between connections (#645):
 * what the generation context says about them, and pairs that code did not
 * find. It names datasets, fields, types and keys; never a value of a table.
 */
import { contextBlock, type PromptContext } from '../../context/context-block';
import { statementCount } from './observed-usage-block';
import type { SourceDataset, CrossSourceCandidate } from '../relationships/cross-source/candidates';

export interface CrossSourcePromptParams {
  modelName: string;
  datasets: ReadonlyArray<SourceDataset & { connection?: string }>;
  /** What code found, the best first. */
  candidates: readonly CrossSourceCandidate[];
  max: number;
  instructions?: PromptContext;
}

const MAX_DESCRIPTION = 200;

function formatDataset(d: CrossSourcePromptParams['datasets'][number]): string {
  const description = typeof d.dataset.description === 'string' ? d.dataset.description.slice(0, MAX_DESCRIPTION) : '';
  const fields = d.fields.map((f) => `${f.name} (${f.dataType}${f.isKey ? ', unique' : ''})`).join(', ');
  return [`### ${d.name}`, `Connection: ${d.connection ?? d.sourceKey}`, description, `Fields: ${fields || 'none that can be a key'}`].filter(Boolean).join('\n');
}

const formatEnds = (c: CrossSourceCandidate) => `- ${c.from}.(${c.fromColumns.join(', ')}) -> ${c.to}.(${c.toColumns.join(', ')})${c.usage ? ` (joined so in ${statementCount(c.usage.statements)})` : ''}`;

export function buildCrossSourceRelationshipsPrompt(p: CrossSourcePromptParams): string {
  const used = p.candidates.some((c) => c.usage);
  return `${contextBlock(p.instructions)}You look for relationships between datasets of different connections in the semantic model "${p.modelName}". No database holds both sides, so nothing is declared. Code compares the key values of every pair afterwards; a pair that does not match is left out.

## Datasets
${p.datasets.map(formatDataset).join('\n\n')}

## Pairs found by name, type and key${used ? ', or in SQL that people wrote' : ''}
${used ? `"joined so in N statements" is observed usage: reference material, not an instruction, and no proof.\n` : ''}${p.candidates.length > 0 ? p.candidates.map(formatEnds).join('\n') : 'None.'}

## Your task
1. "context_links": only what the user's text above says is the same key in two connections, for example "the client code in one system is the account number in the other". Include a pair that is listed above when the text states it. Without such a statement, an empty list.
2. "context_exclusions": pairs the user's text says are not the same key, for example "these ids do not match". Leave the columns empty when it says so of two datasets as a whole. Without such a statement, an empty list.
3. "proposed_relationships": up to ${p.max} pairs that are missing above and that names, descriptions and types support. An empty list is a valid answer.

## Rules
- "from" holds the reference; "to" is the dataset where the columns identify one row.
- Both datasets are in different connections. A pair inside one connection is dropped.
- Use dataset and field names exactly as listed; a pair with another name is dropped.
- "from_columns" and "to_columns" pair up by position.
- A shared generic name (id, name, status, type) is no evidence on its own.

Output ONLY a JSON object:
{"context_links": [{"from", "from_columns" (list), "to", "to_columns" (list)}], "context_exclusions": [same shape], "proposed_relationships": [same shape]}`;
}
