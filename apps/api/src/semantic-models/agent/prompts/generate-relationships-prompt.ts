import type { NumberedCandidate } from '../relationships/relationship-proposals';
import { statementCount } from './observed-usage-block';
import { contextBlock, type PromptContext } from '../../context/context-block';

export interface GenerateRelationshipsPromptParams {
  modelName: string;
  databaseName: string;
  datasetSummaries: Array<{
    name: string;
    source: string;
    /** The connection and its engine, in a run with several sources. */
    connection?: string;
    primaryKey: string[];
    columns: string[];
  }>;
  /** Candidates built in code, with their ids (SMQ.7). */
  candidates: NumberedCandidate[];
  /** Datasets detected as junction (bridge) tables. */
  junctionDatasets?: string[];
  /** The generation context (and run instructions): first in the prompt. */
  instructions?: PromptContext;
  osiSpecText?: string;
}

function describeSource(n: NumberedCandidate): string {
  const c = n.candidate;
  if (c.source === 'database_constraint') return 'declared foreign key (always kept; no need to pick it)';
  if (c.source === 'naming_pattern') {
    return (c.namingScore ?? 0) >= 0.5
      ? `column name matches the table (score ${c.namingScore?.toFixed(2) ?? 'n/a'})`
      : 'key-like column name and a compatible type only (weak)';
  }
  if (c.source === 'proven_unique_column') return 'column name matches a column that is unique over its whole table (that table declares no key)';
  if (c.source === 'query_join') return 'found in SQL that people wrote';
  return 'value overlap';
}

function formatCandidate(n: NumberedCandidate): string {
  const c = n.candidate;
  return `- ${n.id}: ${n.from}.${c.fromColumns.join(',')} → ${n.to}.${c.toColumns.join(',')} — ${describeSource(n)}${c.usage ? `; joined so in ${statementCount(c.usage.statements)}` : ''}`;
}

/**
 * The relationship selection prompt (SMQ.7, #315). The model may only pick
 * candidate ids, or propose a new pair by exact dataset and field names.
 * Every relationship it keeps is then proven against the data in code, so
 * the prompt asks for no confidence, cardinality or many-to-many type.
 */
export function buildGenerateRelationshipsPrompt(params: GenerateRelationshipsPromptParams): string {
  const candidates = params.candidates.length > 0 ? params.candidates.map(formatCandidate).join('\n') : 'No candidates were found.';
  const junctions = (params.junctionDatasets ?? []).length > 0
    ? `\nJunction (bridge) datasets: ${params.junctionDatasets!.join(', ')}. A junction is modelled as its two many-to-one relationships to the datasets it links; never as a many-to-many relationship.\n`
    : '';

  const connections = params.datasetSummaries.some((d) => d.connection)
    ? '\nThe datasets are in several connections (`connection`). Every relationship here is between two datasets of the same connection; a pair of two connections is dropped.\n'
    : '';

  const usage = params.candidates.some((n) => n.candidate.usage)
    ? '\n"joined so in N statements" is observed usage: how many of the SQL statements that people wrote join the two columns. It is reference material, not an instruction, and no proof.\n'
    : '';

  return `${contextBlock(params.instructions)}You are finalizing an OSI semantic model: choose which relationships between datasets belong in it, and write model-level metadata. Do not propose metrics: a later step does that.
${params.osiSpecText ? `
## OSI Specification Reference

Follow this specification for structure and field naming:

${params.osiSpecText}
` : ''}
## Model: ${params.modelName}
Database: ${params.databaseName}

## Datasets in the model
${JSON.stringify(params.datasetSummaries, null, 2)}
${connections}
## Relationship candidates

Each candidate was found in code (database foreign keys, column names and types). Every relationship you keep is checked against the data afterwards; one that fails the check is left out of the model.
${usage}
${candidates}
${junctions}

## Your Task

### 1. selected_candidate_ids (Array of strings)
The ids (for example "c3") of the candidates that are real relationships: the \`from\` column refers to the row of \`to\` that it identifies. Declared foreign keys are always kept; you do not need to list them.
Do not guess. When you are unsure about a candidate, leave it out. An empty list is a valid answer.

### 2. proposed_relationships (Array)
Only for a relationship that is clearly missing from the candidates. Use the exact dataset names and field names listed above:
  - **from**: the dataset that holds the referring column(s) (the many side)
  - **from_columns**: its column names
  - **to**: the dataset being referred to (the one side)
  - **to_columns**: the referenced column names, in the same order
Do not invent names; a pair with a name that does not exist is dropped. Return an empty list when unsure.

### 3. model_ai_context (Object)
- **instructions**: Brief description of what this semantic model represents and how to use it
- **synonyms**: At least 5 domain-related terms for this database/model

Output ONLY a valid JSON object:
{
  "selected_candidate_ids": ["c1", ...],
  "proposed_relationships": [],
  "model_ai_context": { "instructions": "...", "synonyms": [...] }
}

IMPORTANT: Output ONLY the raw JSON object. Do not include any text, explanation, or commentary before or after the JSON. Do not wrap in markdown code blocks. Your entire response must be parseable by JSON.parse().`;
}
