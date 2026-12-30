/**
 * The dataset draft reuses the describe prompt of generation as it is
 * (`buildDescribeDatasetPrompt`). What only a draft has goes in the prompt's
 * "Instructions from the user" block; the generation context stays first. Pure.
 */
import type { PromptContext } from '../../context/context-block';
import { buildDescribeDatasetPrompt, type DescribeBatch } from '../../agent/prompts/describe-dataset-prompt';
import type { TableProfile } from '../../agent/profile/table-profile';
import type { DraftMode } from '../draft-types';

export interface DatasetDraftPromptParams {
  profile: TableProfile;
  databaseName: string;
  /** The connection of the dataset and its engine, in a model with several sources. */
  connection?: string;
  modelName: string;
  batch: DescribeBatch;
  mode: DraftMode;
  context: PromptContext;
  request: string;
}

const EDITOR_NOTE =
  'A person is editing this dataset by hand. A "comment" is the text it has now, from the database or from the person: keep its meaning and make it clearer.';
const CREATIVE_NOTE =
  'Plausible business terms that the evidence only hints at are welcome as synonyms. Do not present a guess as a fact in a description.';

export function buildDatasetDraftPrompt(p: DatasetDraftPromptParams): string {
  const instructions = [EDITOR_NOTE, p.mode === 'creative' ? CREATIVE_NOTE : '', p.request ? `The person asks: ${p.request}` : '']
    .filter(Boolean)
    .join('\n\n');
  return buildDescribeDatasetPrompt({
    profile: p.profile,
    databaseName: p.databaseName,
    connection: p.connection,
    modelName: p.modelName,
    batch: p.batch,
    context: p.context,
    instructions,
  });
}
