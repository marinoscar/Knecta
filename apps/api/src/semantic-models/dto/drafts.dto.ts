import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { GENERATION_CONTEXT_MAX_LENGTH } from '../context/generation-context';
import { DRAFT_KINDS, DRAFT_MODES, MAX_DRAFT_REQUEST_LENGTH, MAX_EXCLUDED_RELATIONSHIPS } from '../drafts/draft-types';

const name = z.string().trim().min(1).max(500).nullish();
const fragment = z.record(z.unknown());

/** A dataset the prompt can read: a name, and fields (if any) that have one. */
const datasetFragment = z
  .object({
    name: z.string().min(1).max(500),
    fields: z.array(z.object({ name: z.string().min(1).max(500) }).passthrough()).optional(),
  })
  .passthrough();

/**
 * Body of `POST /api/semantic-models/:id/elements/draft` (SMA.4, #622).
 * A member that does not apply may be absent or null. `context`, when it is
 * text, replaces the saved generation context for this request only (an empty
 * string means none).
 */
export const draftRequestSchema = z
  .object({
    kind: z.enum(DRAFT_KINDS),
    fragment: fragment.nullish(),
    elementId: z.string().uuid().nullish(),
    request: z.string().trim().max(MAX_DRAFT_REQUEST_LENGTH).nullish(),
    from: name,
    to: name,
    dataset: name,
    datasetFragment: datasetFragment.nullish(),
    exclude: z.array(fragment).max(MAX_EXCLUDED_RELATIONSHIPS).nullish(),
    mode: z.enum(DRAFT_MODES).default('grounded'),
    context: z.string().max(GENERATION_CONTEXT_MAX_LENGTH).nullish(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (body.kind === 'dataset') {
      if (!body.elementId && !body.fragment) issue('fragment', 'A dataset draft needs the dataset: fragment, or elementId for a stored one');
      if (body.fragment && !datasetFragment.safeParse(body.fragment).success) issue('fragment', 'The dataset needs a name, and every field a name');
    }
    if (body.kind === 'metric' && !body.elementId && !body.request) issue('request', 'Say what the metric should measure');
    if (body.kind === 'relationship' && !body.elementId && !body.datasetFragment && !body.dataset && !body.from && !body.to) {
      issue('dataset', 'A relationship draft needs from and to, a dataset, or datasetFragment');
    }
  });

export class DraftRequestDto extends createZodDto(draftRequestSchema) {}
export type DraftRequestBody = z.infer<typeof draftRequestSchema>;
