/**
 * Prompts of `verify_model` (reviewer, phase `verifier`) and `repair_model`
 * (phase `repair`), SMQ.9 (#317). The reviewer reads a compact view of the
 * model (no sample values, no min or max) and answers findings tied to
 * element keys; the repair call may change only descriptions, labels,
 * synonyms, instructions and `is_time`.
 */

import { contextBlock, type PromptContext } from '../../context/context-block';

export interface PromptFinding {
  elementKey: string;
  kind: string;
  message: string;
  suggestedFix?: string;
}

export function buildVerifierPrompt(params: {
  modelName: string;
  view: Record<string, unknown>;
  /** The datasets of the view are in several connections, each with its `connection`. */
  severalConnections?: boolean;
  /** Deterministic findings on elements of this view. */
  knownIssues: PromptFinding[];
  /** The generation context (and run instructions): first in the prompt. */
  instructions?: PromptContext;
}): string {
  const known = params.knownIssues.length
    ? params.knownIssues.map((f) => `- ${f.elementKey} (${f.kind}): ${f.message}`).join('\n')
    : '(none)';
  return `${contextBlock(params.instructions)}You review a semantic model before it is saved. Structural checks have already passed.

Model: ${params.modelName}

## Model (compact view)
Every dataset, field, relationship and metric has a "key". Use exactly these keys.${params.severalConnections ? ' The datasets are in several connections: "connection" names the one of each dataset and its SQL engine. Judge an expression by the engine of its own datasets.' : ''}

\`\`\`json
${JSON.stringify(params.view)}
\`\`\`

## Issues already found by code
${known}

## What to look for
- wrong_description: a description that is wrong for the element, empty, or only repeats the name.
- ambiguous_name: a label or synonyms that would confuse a reader with another element.
- wrong_time_dimension: a field flagged as time that is not a date or time, or a date field not flagged.
- missing_instruction: a dataset or metric that needs a usage instruction (a filter that must always apply, units, a grain) and has none.
- other: anything else a business user would be misled by.

## Rules
- Report only real problems. An empty list is a valid answer.
- Tie every finding to one exact key from the view. You cannot add or remove elements.
- suggestedFix says how to fix it by changing only the description, label, synonyms, instructions or is_time. Never suggest changing a name, a key, a relationship, an expression or a data type; use null when no such fix applies.
- You may add a suggestedFix for an issue already found by code by reporting a finding on the same key.
- Answer with JSON: {"findings":[{"elementKey":"...","kind":"...","message":"...","suggestedFix":"..." or null}]}`;
}

export interface RepairPromptElement {
  elementKey: string;
  kind: string;
  current: Record<string, unknown>;
  findings: PromptFinding[];
}

export function buildRepairPrompt(params: { modelName: string; elements: RepairPromptElement[]; instructions?: PromptContext }): string {
  const blocks = params.elements
    .map(
      (e) =>
        `### ${e.elementKey} (${e.kind})\nCurrent: ${JSON.stringify(e.current)}\nFindings:\n${e.findings
          .map((f) => `- ${f.kind}: ${f.message}${f.suggestedFix ? `\n  Suggested fix: ${f.suggestedFix}` : ''}`)
          .join('\n')}`,
    )
    .join('\n\n');
  return `${contextBlock(params.instructions)}You repair elements of a semantic model after a review.

Model: ${params.modelName}

## Elements to repair
${blocks}

## Rules
- You may change only: description, label (datasets and fields), synonyms, instructions, is_time (fields only).
- Never change a name, a key, a relationship, an expression or a data type. An edit that tries is discarded.
- Return one edit per element you fix, with its exact elementKey. Set every property you do not change to null.
- is_time stays null unless a finding is about the time flag. true is accepted only for a date or time column, or text with a detected date format.
- Leave an element out when its finding should not be fixed.
- Answer with JSON: {"edits":[{"elementKey":"...","description":null,"label":null,"synonyms":null,"instructions":null,"is_time":null}]}`;
}
