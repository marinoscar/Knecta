import type { DataChat, DataChatMessage, Prisma } from '@prisma/client';
import { withoutJobColumns, type WithoutJobColumns } from '../common/jobs/job-columns';
import type { StoredModelChoice } from '../llm/model-choice.service';

/**
 * The columns that hold which model a chat and its answers use (#1393). A
 * client reads `model` of the chat and `answerModel` and `modelNotice` of the
 * answers instead, so no response holds the columns themselves.
 */

/** A chat as its owner sees it. */
export function chatForOwner<T extends Partial<DataChat>>(chat: T): Omit<T, 'llmModelId' | 'lastModelName'> {
  const { llmModelId: _id, lastModelName: _name, ...rest } = chat;
  return rest;
}

export type MessageForOwner = Omit<WithoutJobColumns<DataChatMessage>, 'modelChoice'>;

/** A message as its owner sees it. An answer that recorded no model, because it has not started or ended before it did, says what was decided for it. */
export function messageForOwner(message: DataChatMessage): MessageForOwner {
  const { modelChoice, ...rest } = withoutJobColumns(message);
  const notice = storedChoice(modelChoice)?.notice;
  const metadata = (rest.metadata ?? {}) as Prisma.JsonObject;
  if (!notice || metadata.answerModel || metadata.modelNotice) return rest;
  return { ...rest, metadata: { ...metadata, modelNotice: { ...notice } } };
}

export const storedChoice = (column: unknown): StoredModelChoice | null => (column ?? null) as StoredModelChoice | null;
