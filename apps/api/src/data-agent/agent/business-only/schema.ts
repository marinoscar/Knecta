import { z } from 'zod';

/** What the first model call says about the question. Checked in code: nothing in it is believed as it is. */
export const BusinessQuestionSchema = z.object({
  kind: z
    .enum(['definition', 'data', 'conversational', 'write_request'])
    .describe(
      'definition = asks what a term means, how terms relate, or what the business model holds; ' +
        'data = asks for records, names, counts, amounts, dates or any other fact; ' +
        'conversational = a greeting, thanks or small talk; write_request = asks to change data or tables',
    ),
  needs: z
    .array(
      z.object({
        phrase: z.string().describe('The words of the question that name the thing, copied from the question'),
        term: z.string().nullable().describe('The key of the listed term it means, exactly as listed; null when no listed term means it'),
      }),
    )
    .describe('Every business thing or property the question is about, one entry each. Empty for conversational and write_request.'),
});

export type BusinessQuestion = z.infer<typeof BusinessQuestionSchema>;
