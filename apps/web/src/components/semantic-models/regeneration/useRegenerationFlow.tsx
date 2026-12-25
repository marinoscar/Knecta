/**
 * One regeneration flow for the model page (SMQ.16): `start(target)` opens
 * the confirm dialog; confirming starts the run (`POST
 * /semantic-models/:id/runs` with `If-Match`) and opens the run view; closing
 * the run view after the run ended reloads the model, and closing it before
 * shows the run's status on the page until it ends (#816). Every entry point (Datasets tab, failed
 * tables, schema changes) calls the same `start`.
 */
import { useCallback, useState, type ReactNode } from 'react';
import type { SemanticModelSource } from '../../../types';
import { createRegenerationRun, runInProgressOf, type OutstandingFailedTable, type RegenerationRequest } from '../../../services/semanticModelRegeneration';
import { RegenerateDialog, regenerationTitle, type RegenerationTarget } from './RegenerateDialog';
import type { RunEnd } from '../runs/useFollowRun';
import { RegenerationRunDialog } from './RegenerationRunDialog';
import { RegenerationStatus } from './RegenerationStatus';

export interface RegenerationFlowOptions {
  modelId: string;
  modelVersion: number;
  failedTables: OutstandingFailedTable[];
  sources?: readonly SemanticModelSource[];
  /** The run ended and its view is closed: reload the model and its counts. */
  onFinished: () => void;
  /** A run whose view was closed before ended: say how. */
  onEndedInBackground?: (title: string, end: RunEnd) => void;
}

export interface RegenerationFlow {
  start: (target: RegenerationTarget) => void;
  /** The dialogs; render once. */
  dialogs: ReactNode;
  /** The run whose view was closed while it worked; null when there is none. */
  status: ReactNode;
}

export function useRegenerationFlow({ modelId, modelVersion, failedTables, sources, onFinished, onEndedInBackground }: RegenerationFlowOptions): RegenerationFlow {
  const [target, setTarget] = useState<RegenerationTarget | null>(null);
  const [run, setRun] = useState<{ id: string; title: string } | null>(null);
  /** The run is followed on the page, not in its view. */
  const [hidden, setHidden] = useState(false);

  const start = useCallback((t: RegenerationTarget) => setTarget(t), []);

  const confirm = useCallback(
    async (request: RegenerationRequest) => {
      let title = target ? regenerationTitle(target, sources, failedTables) : 'Regenerating';
      const id = await createRegenerationRun(modelId, request, modelVersion).then(
        (created) => created.id,
        (err: unknown) => {
          // Another run of the model works, perhaps this one whose answer was lost: follow it
          const live = runInProgressOf(err);
          if (!live) throw err;
          title = 'A regeneration that was already running';
          return live;
        },
      );
      setTarget(null);
      setRun({ id, title });
      setHidden(false);
    },
    [modelId, modelVersion, target, sources, failedTables],
  );

  const dialogs = (
    <>
      <RegenerateDialog modelId={modelId} target={target} failedTables={failedTables} sources={sources} onClose={() => setTarget(null)} onConfirm={confirm} />
      <RegenerationRunDialog
        runId={hidden ? null : (run?.id ?? null)}
        title={run?.title ?? ''}
        onClose={(ended) => {
          if (!ended) return setHidden(true);
          setRun(null);
          onFinished();
        }}
      />
    </>
  );
  const status = run && hidden && (
    <RegenerationStatus
      key={run.id}
      runId={run.id}
      title={run.title}
      onOpen={() => setHidden(false)}
      onEnded={(end) => {
        setRun(null);
        onFinished();
        onEndedInBackground?.(run.title, end);
      }}
    />
  );
  return { start, dialogs, status };
}
