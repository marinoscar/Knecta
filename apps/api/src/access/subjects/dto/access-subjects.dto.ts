import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const SUBJECTS_MAX = 20;

export const accessSubjectsQuerySchema = z.object({
  /** Text in the name of a person or a group, or in an email, without letter case. */
  q: z.string().trim().min(2).max(200),
  limit: z.coerce.number().int().min(1).max(SUBJECTS_MAX).default(SUBJECTS_MAX),
});

export type AccessSubjectsQuery = z.infer<typeof accessSubjectsQuerySchema>;

export class AccessSubjectsQueryDto extends createZodDto(accessSubjectsQuerySchema) {}
