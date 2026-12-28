/**
 * Deletes the PostgreSQL rows of an ontology that is being deleted, in batches
 * (#747). The one place besides the owning services that removes concepts,
 * verified queries, value index rows, Doctor history, usage records,
 * suggestion dismissals, Excel jobs, change history and chats:
 * it deletes, and creates or changes nothing (test/architecture/ontology-deletion.spec.ts).
 */
import { BUSINESS_HISTORY_ROWS } from '../../change-history/history-rows';
import { countRows, DELETE_BATCH_ROWS, deleteRows, type DeleteHooks, type RowTable } from '../../common/jobs/row-batches';
import type { PrismaService } from '../../prisma/prisma.service';

/** Traces hold whole prompts, messages whole answers: fewer per transaction. */
export const TRACE_BATCH_ROWS = 200;
export const MESSAGE_BATCH_ROWS = 200;
/** An Excel job can hold a file of megabytes. */
export const EXCEL_JOB_BATCH_ROWS = 50;
/** Chats per transaction. */
export const CHAT_BATCH = 10;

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

/**
 * Usage elements go before their record, findings before their run. Whatever is
 * not listed is a handful of rows, and goes with the ontology.
 */
const REST: readonly RowTable[] = [
  {
    count: (p, ontologyId) => p.dataAgentAnswerUsageElement.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.dataAgentAnswerUsageElement.findMany(page(ontologyId)),
    remove: (p, id) => p.dataAgentAnswerUsageElement.deleteMany({ where: { id } }),
  },
  {
    count: (p, ontologyId) => p.dataAgentAnswerUsage.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.dataAgentAnswerUsage.findMany(page(ontologyId)),
    remove: (p, id) => p.dataAgentAnswerUsage.deleteMany({ where: { id } }),
  },
  {
    count: (p, ontologyId) => p.dataAgentQuerySuggestionDismissal.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.dataAgentQuerySuggestionDismissal.findMany(page(ontologyId)),
    remove: (p, id) => p.dataAgentQuerySuggestionDismissal.deleteMany({ where: { id } }),
  },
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
  // Excel jobs (#1260); their files and reports go with them
  {
    count: (p, ontologyId) => p.excelJob.count({ where: { ontologyId } }),
    ids: (p, ontologyId) => p.excelJob.findMany({ ...page(ontologyId), take: EXCEL_JOB_BATCH_ROWS }),
    remove: (p, id) => p.excelJob.deleteMany({ where: { id } }),
  },
  ...BUSINESS_HISTORY_ROWS,
];

export const countGlossaryRows = (prisma: PrismaService, ontologyId: string) => countRows(GLOSSARY, prisma, ontologyId);
export const countChats = (prisma: PrismaService, ontologyId: string) => prisma.dataChat.count({ where: { ontologyId } });
export const countRestRows = (prisma: PrismaService, ontologyId: string) => countRows(REST, prisma, ontologyId);

export const deleteGlossaryRows = (prisma: PrismaService, ontologyId: string, hooks: DeleteHooks) =>
  deleteRows(GLOSSARY, prisma, ontologyId, hooks);
export const deleteRestRows = (prisma: PrismaService, ontologyId: string, hooks: DeleteHooks) => deleteRows(REST, prisma, ontologyId, hooks);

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
