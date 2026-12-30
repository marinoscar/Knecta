import type { NewRun, SemanticRunJobs } from '../../semantic-run-jobs.service';

/** `SemanticRunJobs` that stores a run and its audit row as the real one does, and starts no work on it. */
export function storedRuns(prisma: any): SemanticRunJobs {
  const start = async ({ userId, data, auditMeta, attach }: NewRun) => {
    const run = await prisma.semanticModelRun.create({ data: { ...data, status: 'executing', createdByUserId: userId } });
    await prisma.auditEvent?.create({
      data: { actorUserId: userId, action: 'semantic_models:run:create', targetType: 'semantic_model_run', targetId: run.id, meta: auditMeta },
    });
    // The context parts of the run, as in the transaction of the real one
    await attach?.(prisma, run.id);
    return { run, done: Promise.resolve(undefined) };
  };
  return { start, cancel: () => undefined, assertLlmConfigured: async () => undefined } as unknown as SemanticRunJobs;
}
