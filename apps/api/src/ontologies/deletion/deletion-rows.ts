/**
 * Deletes the PostgreSQL rows of an ontology that is being deleted, in batches
 * (#747). The one place besides the owning services that removes concepts,
 * verified queries, value index rows, Doctor history and chats: it deletes, and
 * creates or changes nothing (test/architecture/ontology-deletion.spec.ts).
 */
import type { PrismaService } from '../../prisma/prisma.service';

/** Rows per transaction. */
export const DELETE_BATCH_ROWS = 1000;
/** Traces hold whole prompts, messages whole answers: fewer per transaction. */
export const TRACE_BATCH_ROWS = 200;
export const MESSAGE_BATCH_ROWS = 200;
/** Chats per transaction. */
export const CHAT_BATCH = 10;

/** What the caller does around a batch. */
export interface DeleteHooks {
  /** Before every batch; throws when the deletion is no longer this worker's. */
  beforeBatch: () => Promise<void>;
  onProgress: (deleted: number) => void;
}

interface RowTable {
  count(prisma: PrismaService, ontologyId: string): Promise<number>;
  ids(prisma: PrismaService, ontologyId: string): Promise<{ id: string }[]>;
  remove(prisma: PrismaService, id: { in: string[] }): Promise<{ count: number }>;
}

const page = (ontologyId: string) => ({ where: { ontologyId }, select: { id: true }, take: DELETE_BATCH_ROWS }) as const;

/** Relationships and mappings go before the concepts they hang from, so a concept's cascade is empty. */
const GLOSSARY: readonly RowTable[] = [
  {
    count: (p, ontologyId) => p.ontologyConceptRelationship.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.ontologyConceptRelationship.findMany(page(ontologyId)),
    remove: (p, id) => p.ontologyConceptRelationship.deleteMany({ where: { id } }),
  },
  {
    count: (p, ontologyId) => p.ontologyConceptMapping.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.ontologyConceptMapping.findMany(page(ontologyId)),
    remove: (p, id) => p.ontologyConceptMapping.deleteMany({ where: { id } }),
  },
  {
    count: (p, ontologyId) => p.ontologyConcept.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.ontologyConcept.findMany(page(ontologyId)),
    remove: (p, id) => p.ontologyConcept.deleteMany({ where: { id } }),
  },
];

/** Findings go before their run. Whatever is not listed is a handful of rows, and goes with the ontology. */
const REST: readonly RowTable[] = [
  {
    count: (p, ontologyId) => p.dataAgentVerifiedQuery.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.dataAgentVerifiedQuery.findMany(page(ontologyId)),
    remove: (p, id) => p.dataAgentVerifiedQuery.deleteMany({ where: { id } }),
  },
  {
    count: (p, ontologyId) => p.ontologyFieldValue.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.ontologyFieldValue.findMany(page(ontologyId)),
    remove: (p, id) => p.ontologyFieldValue.deleteMany({ where: { id } }),
  },
  {
    count: (p, ontologyId) => p.ontologyFieldValueStat.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.ontologyFieldValueStat.findMany(page(ontologyId)),
    remove: (p, id) => p.ontologyFieldValueStat.deleteMany({ where: { id } }),
  },
  {
    count: (p, ontologyId) => p.ontologyDoctorFinding.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.ontologyDoctorFinding.findMany(page(ontologyId)),
    remove: (p, id) => p.ontologyDoctorFinding.deleteMany({ where: { id } }),
  },
  {
    count: (p, ontologyId) => p.ontologyDoctorRun.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.ontologyDoctorRun.findMany(page(ontologyId)),
    remove: (p, id) => p.ontologyDoctorRun.deleteMany({ where: { id } }),
  },
];

const sumOf = async (tables: readonly RowTable[], prisma: PrismaService, ontologyId: string): Promise<number> => {
  let sum = 0;
  for (const table of tables) sum += await table.count(prisma, ontologyId);
  return sum;
};

async function removeAll(tables: readonly RowTable[], prisma: PrismaService, ontologyId: string, hooks: DeleteHooks): Promise<void> {
  for (const table of tables) {
    for (;;) {
      await hooks.beforeBatch();
      const rows = await table.ids(prisma, ontologyId);
      if (rows.length === 0) break;
      hooks.onProgress((await table.remove(prisma, { in: rows.map((r) => r.id) })).count);
    }
  }
}

export const countGlossaryRows = (prisma: PrismaService, ontologyId: string) => sumOf(GLOSSARY, prisma, ontologyId);
export const countChats = (prisma: PrismaService, ontologyId: string) => prisma.dataChat.count({ where: { ontologyId } });
export const countRestRows = (prisma: PrismaService, ontologyId: string) => sumOf(REST, prisma, ontologyId);

export const deleteGlossaryRows = (prisma: PrismaService, ontologyId: string, hooks: DeleteHooks) =>
  removeAll(GLOSSARY, prisma, ontologyId, hooks);
export const deleteRestRows = (prisma: PrismaService, ontologyId: string, hooks: DeleteHooks) => removeAll(REST, prisma, ontologyId, hooks);

/**
 * Every chat, benchmark trial chats included, a few per transaction. The
 * traces go first, and the messages of chats that hold many, in batches of
 * their own: one long chat never makes one long transaction. What hangs from
 * the last messages (feedback, reviews, shares) goes with the chat.
 */
export async function deleteChats(prisma: PrismaService, ontologyId: string, { beforeBatch, onProgress }: DeleteHooks): Promise<void> {
  for (;;) {
    await beforeBatch();
    const chats = await prisma.dataChat.findMany({ where: { ontologyId }, select: { id: true }, orderBy: { id: 'asc' }, take: CHAT_BATCH });
    if (chats.length === 0) return;
    const ofChats = { in: chats.map((c) => c.id) };

    for (;;) {
      const traces = await prisma.llmTrace.findMany({ where: { message: { chatId: ofChats } }, select: { id: true }, take: TRACE_BATCH_ROWS });
      if (traces.length === 0) break;
      await beforeBatch();
      await prisma.llmTrace.deleteMany({ where: { id: { in: traces.map((t) => t.id) } } });
    }
    while ((await prisma.dataChatMessage.count({ where: { chatId: ofChats } })) > MESSAGE_BATCH_ROWS) {
      const messages = await prisma.dataChatMessage.findMany({ where: { chatId: ofChats }, select: { id: true }, take: MESSAGE_BATCH_ROWS });
      await beforeBatch();
      await prisma.dataChatMessage.deleteMany({ where: { id: { in: messages.map((m) => m.id) } } });
    }
    await beforeBatch();
    onProgress((await prisma.dataChat.deleteMany({ where: { id: ofChats } })).count);
  }
}
