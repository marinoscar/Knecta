/**
 * The rows of a list of context parts, shared by the context of a model and
 * that of a draft (#1340). Every function that writes takes the client of its
 * caller, whose transaction holds the lock of the owner.
 */
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { CONTEXT_FILE_SELECT, factsOf, MAX_CONTEXT_FILES, sameFile, toFileColumns, type ContextFileColumns, type ContextFileFacts } from './context-file-facts';
import { CONTEXT_KIND_SELECT, toKindColumns } from './context-part-kind';
import { isBlank, type ContextPartContent, type ContextPartWrite } from './context-parts';

/** A user as the context response shows them. */
export interface ContextUser {
  id: string;
  name: string | null;
}

/** A whole part; the id of a stored part keeps who added it and when. `file`: what a restore brings back of a file. */
export type ContextPartInput = ContextPartContent & { id?: string; file?: ContextFileFacts | null };

export const PART_SELECT = {
  id: true,
  position: true,
  ...CONTEXT_KIND_SELECT,
  title: true,
  text: true,
  addedById: true,
  addedAt: true,
  ...CONTEXT_FILE_SELECT,
} as const satisfies Prisma.SemanticModelContextPartSelect;

/** A row of `PART_SELECT` after `withKind`, which takes `isSql` away. */
export type StoredPart = ContextPartContent & ContextFileColumns & { id: string; position: number; addedById: string | null; addedAt: Date; isSql?: never };
/** What a write stores of one part. `stored`: the row that stays, with its id and who added it. */
export type NextPart = ContextPartContent & { stored?: StoredPart; file: ContextFileFacts | null };

/** Larger than any position: rows moved up by it are out of the way of the new positions, which are unique per owner. */
const OUT_OF_THE_WAY = 1_000_000;

export const contextFileNotFound = () => new NotFoundException({ code: 'CONTEXT_FILE_NOT_FOUND', message: 'The context has no such file' });

export const contextFileLimit = () =>
  new ConflictException({
    code: 'CONTEXT_FILE_LIMIT',
    message: `A semantic model can have at most ${MAX_CONTEXT_FILES} context files`,
    details: { maxFiles: MAX_CONTEXT_FILES },
  });

/** Counted for the limit; a file that could not be read is one too. */
export const fileCount = (parts: readonly ContextPartContent[]): number => parts.filter(({ kind }) => kind !== 'text').length;

/** Uploads to a model that join its context by themselves once they are read: their place is kept for them. */
export const joiningFiles = (modelId: string) =>
  ({ stagedModelId: modelId, fileJobs: { some: { staged: false, status: 'running' } } }) satisfies Prisma.SemanticModelContextPartWhereInput;

export const contextFileReading = (message: string) => new ConflictException({ code: 'CONTEXT_FILE_READING', message });

/** The list as it will be stored: an entry without a text is the part as it is, and a typed one without text is left out. */
export function resolveContextParts(open: readonly StoredPart[], parts: readonly (ContextPartInput | ContextPartWrite)[]): NextPart[] {
  // An id counts once, and only for a part of this owner
  const left = new Map(open.map((p) => [p.id, p]));
  return parts.flatMap((p): NextPart[] => {
    const stored = p.id ? left.get(p.id) : undefined;
    if (stored) left.delete(stored.id);
    const facts = stored ? factsOf(stored) : null;
    const given = 'file' in p ? p.file : undefined;
    // Not read, or not yet: a file whose text is empty
    const unread = isBlank(p.text ?? '') && !!facts && (facts.readStatus === null || facts.readStatus === 'unreadable');
    if (given === undefined && (p.text === undefined || unread)) {
      if (!stored) throw contextFileNotFound();
      return [{ stored, kind: stored.kind, title: stored.title, text: stored.text, file: facts }];
    }
    const text = p.text ?? '';
    if (isBlank(text) && given?.readStatus !== 'unreadable') return [];
    const kind = p.kind ?? stored?.kind ?? 'text';
    // Another text is not what was read of the file
    const file = given !== undefined ? given : facts && kind !== 'text' && stored!.text === text ? facts : null;
    return [{ stored, kind, title: p.title ?? '', text, file }];
  });
}

export type PartOwnerColumns = { semanticModelId: string } | { draftId: string };

/**
 * Makes the saved parts of the owner this list. Rows that stay are changed in
 * place: a file keeps its id, and its text is not written again. `staged`: the
 * uploaded files of a model that this write saves; each gets its model and its
 * position in one statement. The sections of what changed are made by the
 * `splitPending` that the caller runs next.
 */
export async function replaceContextParts(
  tx: Prisma.TransactionClient,
  owner: PartOwnerColumns,
  current: readonly StoredPart[],
  parts: readonly NextPart[],
  { userId, now, staged }: { userId: string; now: Date; staged?: ReadonlySet<string> },
): Promise<void> {
  const stays = new Set(parts.map((p) => p.stored?.id));
  const removed = current.filter((p) => !stays.has(p.id)).map((p) => p.id);
  if (removed.length > 0) await tx.semanticModelContextPart.deleteMany({ where: { id: { in: removed } } });
  await tx.semanticModelContextPart.updateMany({ where: owner, data: { position: { increment: OUT_OF_THE_WAY } } });
  const added: Prisma.SemanticModelContextPartCreateManyInput[] = [];
  for (const [position, { stored, kind, title, text, file }] of parts.entries()) {
    if (!stored) {
      added.push({ ...owner, position, ...toKindColumns(kind), title, text, ...toFileColumns(file), addedById: userId, addedAt: now });
      continue;
    }
    const sameFacts = sameFile(file, factsOf(stored));
    const splitAgain = text !== stored.text || title !== stored.title || kind !== stored.kind || !sameFacts;
    const saved = 'semanticModelId' in owner && staged?.has(stored.id) ? owner : null;
    const { count } = await tx.semanticModelContextPart.updateMany({
      where: { id: stored.id, ...(saved ? { stagedModelId: saved.semanticModelId } : owner) },
      data: {
        position,
        ...(saved ? { ...saved, stagedModelId: null, stagedAt: null } : {}),
        ...(kind === stored.kind ? {} : toKindColumns(kind)),
        ...(title === stored.title ? {} : { title }),
        ...(text === stored.text ? {} : { text }),
        ...(sameFacts ? {} : toFileColumns(file)),
        ...(splitAgain ? { sectionsSplitterVersion: null } : {}),
      },
    });
    // A staged file that was taken back, or saved by another request, since it was read
    if (count === 0) throw contextFileNotFound();
  }
  if (added.length > 0) await tx.semanticModelContextPart.createMany({ data: added });
}

/** The people a context names, by id. */
export async function contextUsers(prisma: Pick<PrismaService, 'user'>, ids: readonly (string | null)[]): Promise<(id: string | null) => ContextUser | null> {
  const known = [...new Set(ids.filter((x): x is string => !!x))];
  const users = known.length
    ? await prisma.user.findMany({ where: { id: { in: known } }, select: { id: true, displayName: true, providerDisplayName: true, email: true } })
    : [];
  return (id) => {
    if (!id) return null;
    const u = (users ?? []).find((x) => x.id === id);
    return { id, name: u ? u.displayName || u.providerDisplayName || u.email || null : null };
  };
}
