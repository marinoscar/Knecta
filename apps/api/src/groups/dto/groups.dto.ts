import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const GROUP_NAME_MAX = 80;
export const GROUP_DESCRIPTION_MAX = 300;
/** Members one request may name, repeats included. */
export const GROUP_MEMBERS_MAX = 500;
export const GROUP_PAGE_SIZE = 25;
export const GROUP_MAX_PAGE_SIZE = 100;

const name = z.string().trim().min(1).max(GROUP_NAME_MAX);

/** An empty description is none. */
const description = z
  .string()
  .trim()
  .max(GROUP_DESCRIPTION_MAX)
  .nullable()
  .transform((text) => text || null);

/** Each person counts once. */
const memberIds = z
  .array(z.string().uuid())
  .max(GROUP_MEMBERS_MAX)
  .transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))]);

export const groupListQuerySchema = z.object({
  /** Text in the group name, without letter case; empty is the same as none. */
  q: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(200).optional()),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(GROUP_MAX_PAGE_SIZE).default(GROUP_PAGE_SIZE),
});

export const createGroupSchema = z
  .object({ name, description: description.optional(), memberIds: memberIds.optional() })
  .strict();

/** A key left out is not changed; `description: null` removes it. */
export const updateGroupSchema = z.object({ name: name.optional(), description: description.optional() }).strict();

export const setGroupMembersSchema = z.object({ memberIds }).strict();

export type GroupListQuery = z.infer<typeof groupListQuerySchema>;
export type CreateGroup = z.infer<typeof createGroupSchema>;
export type UpdateGroup = z.infer<typeof updateGroupSchema>;

export class GroupListQueryDto extends createZodDto(groupListQuerySchema) {}
export class CreateGroupDto extends createZodDto(createGroupSchema) {}
export class UpdateGroupDto extends createZodDto(updateGroupSchema) {}
export class SetGroupMembersDto extends createZodDto(setGroupMembersSchema) {}
