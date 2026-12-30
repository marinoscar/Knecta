import { z } from 'zod';
import { component, pageOf } from '../openapi/response-schema';

const groupFields = {
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  memberCount: z.number(),
  grantCount: z.number().describe('Items shared with the group. They stop being shared with it when it is deleted.'),
};

const displayName = () => z.string().describe('The email for a person without a name.');

export const GroupSchema = component(
  'Group',
  z.object({
    ...groupFields,
    members: z.array(z.object({ id: z.string(), displayName: displayName() })).describe('The first 5 by name; `memberCount` counts all.'),
  }),
);

export const GroupPageSchema = component('GroupPage', z.object({ ...pageOf(GroupSchema) }));

export const GroupDetailSchema = component(
  'GroupDetail',
  z.object({
    ...groupFields,
    members: z
      .array(
        z.object({
          id: z.string(),
          displayName: displayName(),
          email: z.string(),
          role: z.string().nullable().describe('The role with the most rights of the person; null without one.'),
          isActive: z.boolean().describe('False for a disabled person, who stays a member.'),
        }),
      )
      .describe('Every member, by name.'),
  }),
);
