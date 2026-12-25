import { z } from 'zod';
import { component, dateTime } from '../openapi/response-schema';

export const AllowlistEntrySchema = component(
  'AllowlistEntry',
  z.object({
    addedBy: z.object({
      id: z.string(),
      email: z.string(),
    }).nullable(),
    id: z.string(),
    email: z.string(),
    addedById: z.string().nullable(),
    addedAt: dateTime(),
    claimedById: z.string().nullable(),
    claimedAt: dateTime().nullable(),
    notes: z.string().nullable(),
    invitedRole: z.string().nullable(),
  }),
);

export const AllowlistListItemSchema = component(
  'AllowlistListItem',
  z.object({
    addedBy: z.object({
      id: z.string(),
      email: z.string(),
    }).nullable(),
    claimedBy: z.object({
      id: z.string(),
      email: z.string(),
    }).nullable(),
    id: z.string(),
    email: z.string(),
    addedById: z.string().nullable(),
    addedAt: dateTime(),
    claimedById: z.string().nullable(),
    claimedAt: dateTime().nullable(),
    notes: z.string().nullable(),
    invitedRole: z.string().nullable(),
  }),
);

export const AllowlistPageSchema = component(
  'AllowlistPage',
  z.object({
    items: z.array(AllowlistListItemSchema),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
    totalPages: z.number(),
  }),
);
