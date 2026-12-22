import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DOMAIN_STATUSES } from '../domains/domain-document';

/**
 * SMQ.19 (#482): the whole wanted domain state of a semantic model. Name and
 * description lengths, unique names and known datasets are checked by
 * `validateDomainState` and answered with 422 and a `problems` list, so the
 * shape here is loose on purpose.
 */
export const putDomainsSchema = z
  .object({
    domains: z
      .array(
        z
          .object({
            name: z.string().max(500),
            description: z.string().max(5000).optional(),
            /** Only `accepted` has an effect: it accepts an unchanged suggested domain. */
            status: z.enum(DOMAIN_STATUSES).optional(),
            /** The name the domain had, when this call renames it. */
            previousName: z.string().max(500).optional(),
            /**
             * `ai` on a new domain: it comes from a suggestion the user applies, and is
             * stored with origin `ai`, status `accepted`. Any other value on a new domain,
             * or one that differs from an existing domain's origin, is a 422 problem.
             */
            origin: z.string().max(50).optional(),
          })
          .strict(),
      )
      .max(500),
    assignments: z
      .array(
        z
          .object({
            dataset: z.string().min(1).max(500),
            domain: z.string().max(500).nullable(),
            /** Why the dataset is in this domain (a suggestion's reason); at most 200 characters after trimming. */
            reason: z.string().max(5000).optional(),
          })
          .strict(),
      )
      .max(10000)
      .default([]),
  })
  .strict();
export class PutDomainsDto extends createZodDto(putDomainsSchema) {}
export type PutDomainsBody = z.infer<typeof putDomainsSchema>;

export const suggestDomainsSchema = z
  .object({
    /** LLM provider type; the default provider when omitted. */
    llmProvider: z.string().min(1).max(100).optional(),
  })
  .strict();
export class SuggestDomainsDto extends createZodDto(suggestDomainsSchema) {}
export type SuggestDomainsBody = z.infer<typeof suggestDomainsSchema>;
