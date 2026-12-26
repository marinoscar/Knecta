import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { dailyTokenCapSchema } from '../../common/schemas/settings.schema';

export const updateUserSchema = z.object({
  displayName: z.string().max(100).optional(),
  isActive: z.boolean().optional(),
  /** Most tokens in a UTC day; null removes the cap (#991). */
  dailyTokenCap: dailyTokenCapSchema.optional(),
});

export class UpdateUserDto extends createZodDto(updateUserSchema) {}
