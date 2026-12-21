import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** `:key` of the suite routes: a pack key such as `knecta-fixture`. */
export const suiteKeyParamSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'key must use lowercase letters, digits and hyphens'),
});

export class SuiteKeyParamDto extends createZodDto(suiteKeyParamSchema) {}
