import { Prisma } from '@prisma/client';

/** Code of the `message_error` event of an answer whose chat was deleted while it ran. */
export const CHAT_DELETED = 'chat_deleted';

/** The chat went while its answer was running, on its own or with its ontology (#747). The text is shown in the browser. */
export class ChatDeletedError extends Error {
  constructor() {
    super('This chat was deleted, so the answer was not kept.');
    this.name = 'ChatDeletedError';
  }
}

/**
 * Runs a write to a chat, and `gone` instead of its error when the row is no
 * longer there: P2025, the row to update; P2003, the row a new one points to.
 */
export async function whenChatGone<T>(write: () => Promise<T>, gone: () => T): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2025' || error.code === 'P2003')) return gone();
    throw error;
  }
}
