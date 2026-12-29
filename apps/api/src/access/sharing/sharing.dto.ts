import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const setGrantSchema = z
  .object({
    subject: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('everyone') }).strict(),
      z.object({ kind: z.literal('user'), id: z.string().uuid() }).strict(),
      z.object({ kind: z.literal('group'), id: z.string().uuid() }).strict(),
    ]),
    level: z.enum(['use', 'edit']),
  })
  .strict();

export type SetGrant = z.infer<typeof setGrantSchema>;
export class SetGrantDto extends createZodDto(setGrantSchema) {}

export const setOwnerSchema = z.object({ userId: z.string().uuid() }).strict();
export class SetOwnerDto extends createZodDto(setOwnerSchema) {}
