import type { PrismaClient } from '@prisma/client';
import { HISTORY_FULL_COPY_EVERY_DEFAULT, resolveChangeHistorySettings } from '../common/schemas/settings.schema';

/** Kept by `HistorySettingsService`; the default until it has read the setting, and in a script without it. */
let every: number = HISTORY_FULL_COPY_EVERY_DEFAULT;

/**
 * A full copy of the state is stored every this many versions
 * (`changeHistory.fullCopyEvery`; docs/specs/CHANGE-HISTORY.md, "Settings").
 * Called inside the transaction of a write, so it reads no database: a query
 * that fails would end that transaction, and one on another connection could
 * wait for it. Whatever the number is, every version can be rebuilt.
 */
export async function fullCopyEvery(): Promise<number> {
  return every;
}

export function setFullCopyEvery(versions: number): void {
  every = versions;
}

/** `changeHistory.retentionDays` for an answer. The job that deletes reads the stored value itself. */
export async function historyRetentionDays(db: Pick<PrismaClient, 'systemSettings'>): Promise<number> {
  const row = await db.systemSettings.findUnique({ where: { key: 'global' }, select: { value: true } });
  return resolveChangeHistorySettings((row?.value as { changeHistory?: unknown } | null | undefined)?.changeHistory).retentionDays;
}
