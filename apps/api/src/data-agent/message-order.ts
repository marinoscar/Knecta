import { Prisma } from '@prisma/client';

/**
 * Order of the messages of a chat. A question and its assistant placeholder are
 * created in one transaction, so they share the same `createdAt`: sorting by
 * time alone can return the answer before its question. The role breaks the tie
 * ('user' sorts after 'assistant', so descending puts the question first).
 */
export const MESSAGES_OLDEST_FIRST = [
  { createdAt: 'asc' },
  { role: 'desc' },
] satisfies Prisma.DataChatMessageOrderByWithRelationInput[];

/** Exact reverse of `MESSAGES_OLDEST_FIRST`, to take the last messages of a chat. */
export const MESSAGES_NEWEST_FIRST = [
  { createdAt: 'desc' },
  { role: 'asc' },
] satisfies Prisma.DataChatMessageOrderByWithRelationInput[];
