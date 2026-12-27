import { NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { isOntologyDeleting, lockUnlessDeleting } from '../../ontologies/deletion/deletion-guard';
import { MISSING_ROLE, USAGE_GAPS_DERIVE_VERSION } from './usage-codes';
import type { AnswerUsage } from './usage.types';

/**
 * The only writer of `data_agent_answer_usage` and its elements (QU.2, #1053).
 * Spec: docs/specs/QUESTION-USAGE.md, "Recording".
 */

/** The answer a usage record belongs to. */
export interface AnswerUsageIds {
  ontologyId: string;
  messageId: string;
  chatId: string;
  /** The chat owner; null when the user was deleted. */
  userId: string | null;
  /** The message's `createdAt`. */
  answeredAt: Date;
}

/**
 * Writes the record of one answer over an earlier one, with its elements, in
 * one transaction (that of `db` when it is one). False, with nothing written,
 * when the ontology is being deleted or is gone.
 *
 * Two writers of one answer at a time are safe: the upsert is a single
 * `INSERT ... ON CONFLICT DO UPDATE` (unique `message_id` only, no nested
 * write; keep it so), and its row lock makes the second wait before it
 * replaces the elements. The last one wins.
 *
 * `keepUse` is for a rebuild: a stored record that lacks only what was missed
 * gets those rows and the version, and nothing else of it is written.
 */
export async function saveAnswerUsage(
  db: PrismaClient | Prisma.TransactionClient,
  ids: AnswerUsageIds,
  usage: AnswerUsage,
  { keepUse = false } = {},
): Promise<boolean> {
  try {
    if ('$transaction' in db && typeof db.$transaction === 'function') await db.$transaction((tx) => write(tx, ids, usage, keepUse));
    else await write(db, ids, usage, keepUse);
    return true;
  } catch (error) {
    // Both come from the check, before the first write
    if (isOntologyDeleting(error) || error instanceof NotFoundException) return false;
    throw error;
  }
}

async function write(tx: Prisma.TransactionClient, ids: AnswerUsageIds, usage: AnswerUsage, keepUse: boolean): Promise<void> {
  const { ontologyId, messageId, chatId, userId, answeredAt } = ids;
  await lockUnlessDeleting(tx, ontologyId);
  if (keepUse && (await writeMissingOnly(tx, ids, usage))) return;

  const { elements, missing = [], pattern, ...columns } = usage;
  const data = {
    ...columns,
    pattern: pattern === null ? Prisma.DbNull : (pattern as unknown as Prisma.InputJsonValue),
    ontologyId,
    chatId,
    userId,
    answeredAt,
  };
  const { id: usageId } = await tx.dataAgentAnswerUsage.upsert({
    where: { messageId },
    create: { ...data, messageId },
    update: data,
    select: { id: true },
  });
  await tx.dataAgentAnswerUsageElement.deleteMany({ where: { usageId } });
  const rows = [...elements, ...missing];
  if (rows.length > 0) {
    await tx.dataAgentAnswerUsageElement.createMany({ data: rows.map((e) => ({ ...e, usageId, ontologyId, answeredAt })) });
  }
}

/**
 * Version 3 added only what an answer missed (#1234). A record of version 2 was
 * derived with the semantic model of its time: derived again with that of now,
 * its pattern key could change, and a dismissed suggestion come back. So only
 * the `missing` rows are written. False when the stored record is no such one,
 * or was made while the model could not be read: it is then derived in full.
 */
async function writeMissingOnly(tx: Prisma.TransactionClient, { ontologyId, messageId, answeredAt }: AnswerUsageIds, { deriveVersion, missing = [] }: AnswerUsage): Promise<boolean> {
  if (deriveVersion !== USAGE_GAPS_DERIVE_VERSION) return false;
  const { count } = await tx.dataAgentAnswerUsage.updateMany({
    where: { messageId, deriveVersion: USAGE_GAPS_DERIVE_VERSION - 1, NOT: { patternGaps: { has: 'time_fields_unknown' } } },
    data: { deriveVersion },
  });
  if (count === 0) return false;
  const { id: usageId } = await tx.dataAgentAnswerUsage.findUniqueOrThrow({ where: { messageId }, select: { id: true } });
  await tx.dataAgentAnswerUsageElement.deleteMany({ where: { usageId, role: MISSING_ROLE } });
  if (missing.length > 0) await tx.dataAgentAnswerUsageElement.createMany({ data: missing.map((e) => ({ ...e, usageId, ontologyId, answeredAt })) });
  return true;
}

/** Deletes at most `limit` records of answers from before `cutoff`, with their elements (cascade). */
export function deleteAnswerUsageBefore(db: PrismaClient, cutoff: Date, limit: number): Promise<number> {
  return db.$executeRaw`
    DELETE FROM data_agent_answer_usage
    WHERE id IN (SELECT u.id FROM data_agent_answer_usage u WHERE u.answered_at < ${cutoff} LIMIT ${limit}::int)
  `;
}
