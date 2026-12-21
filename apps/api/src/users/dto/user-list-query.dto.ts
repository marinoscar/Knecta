import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const userListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().optional(),
  role: z.string().optional(),
  isActive: z.enum(['true', 'false']).optional().transform((v) => v !== undefined ? v === 'true' : undefined),
  // AUTH.5: active and disabled users, or pending invitations only.
  status: z.enum(['active', 'disabled', 'invited']).optional(),
  sortBy: z.enum(['email', 'createdAt', 'updatedAt']).default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
});

export class UserListQueryDto extends createZodDto(userListQuerySchema) {}
