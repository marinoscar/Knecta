import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** Body of `POST /api/benchmarks/suites/:key/generated` (BM.19). */
export const generateSemanticsSchema = z
  .object({
    /** Run the agent again even when a variant for the current settings is cached. */
    regenerate: z.boolean().optional(),
  })
  .strict();
export class GenerateSemanticsDto extends createZodDto(generateSemanticsSchema) {}

/** Body of `POST /api/benchmarks/suites/:key/restore` (optional). */
export const restoreSuiteSchema = z
  .object({
    /** Also delete the generated variant (BM.19); by default restore keeps it. */
    removeGenerated: z.boolean().optional(),
  })
  .strict();
export class RestoreSuiteDto extends createZodDto(restoreSuiteSchema) {}
