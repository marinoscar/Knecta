import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const PAT_DURATION_UNITS = ['minutes', 'days', 'months'] as const;
export type PatDurationUnitValue = (typeof PAT_DURATION_UNITS)[number];

export const createPatSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name is required')
    .max(100, 'Name must be 100 characters or less'),
  durationValue: z
    .number()
    .int('Duration must be a whole number')
    .min(1, 'Duration must be at least 1')
    .max(999, 'Duration must be at most 999'),
  durationUnit: z.enum(PAT_DURATION_UNITS),
});

export class CreatePatDto extends createZodDto(createPatSchema) {}
