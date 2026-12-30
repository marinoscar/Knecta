import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** In lower case, as PostgreSQL answers it: the service compares ids as text. */
const idSchema = z.string().uuid().toLowerCase();

export const setGrantSchema = z
  .object({
    subject: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('everyone') }).strict(),
      z.object({ kind: z.literal('user'), id: idSchema }).strict(),
      z.object({ kind: z.literal('group'), id: idSchema }).strict(),
    ]),
    level: z.enum(['use', 'edit']),
  })
  .strict();

export type SetGrant = z.infer<typeof setGrantSchema>;
export class SetGrantDto extends createZodDto(setGrantSchema) {}

export const setOwnerSchema = z.object({ userId: idSchema }).strict();
export class SetOwnerDto extends createZodDto(setOwnerSchema) {}
