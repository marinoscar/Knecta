/**
 * One regeneration flow for the model page (SMQ.16): `start(target)` opens
 * the confirm dialog; confirming creates the run (`POST
 * /semantic-models/:id/runs` with `If-Match`) and opens the run view; closing
 * the run view reloads the model. Every entry point (Datasets tab, failed
 * tables, schema changes) calls the same `start`.
 */
import { useCallback, useState, type ReactNode } from 'react';
import type { SemanticModelSource } from '../../../types';
import { createRegenerationRun, type OutstandingFailedTable, type RegenerationRequest } from '../../../services/semanticModelRegeneration';
import { RegenerateDialog, regenerationTitle, type RegenerationTarget } from './RegenerateDialog';
import { RegenerationRunDialog } from './RegenerationRunDialog';

export interface RegenerationFlowOptions {
  modelId: string;
  modelVersion: number;
  failedTables: OutstandingFailedTable[];
  sources?: readonly SemanticModelSource[];
  /** After the run view closes: reload the model and its counts. */
  onFinished: () => void;
}

export interface RegenerationFlow {
  start: (target: RegenerationTarget) => void;
  /** The dialogs; render once. */
  dialogs: ReactNode;
}

export function useRegenerationFlow({ modelId, modelVersion, failedTables, sources, onFinished }: RegenerationFlowOptions): RegenerationFlow {
  const [target, setTarget] = useState<RegenerationTarget | null>(null);
  const [run, setRun] = useState<{ id: string; title: string } | null>(null);

  const start = useCallback((t: RegenerationTarget) => setTarget(t), []);

  const confirm = useCallback(
    async (request: RegenerationRequest) => {
      const created = await createRegenerationRun(modelId, request, modelVersion);
      const title = target ? regenerationTitle(target, sources, failedTables) : 'Regenerating';
      setTarget(null);
      setRun({ id: created.id, title });
    },
    [modelId, modelVersion, target, sources, failedTables],
  );

  const dialogs = (
    <>
      <RegenerateDialog modelId={modelId} target={target} failedTables={failedTables} sources={sources} onClose={() => setTarget(null)} onConfirm={confirm} />
      <RegenerationRunDialog
        runId={run?.id ?? null}
        title={run?.title ?? ''}
        onClose={() => {
          setRun(null);
          onFinished();
        }}
      />
    </>
  );
  return { start, dialogs };
}
