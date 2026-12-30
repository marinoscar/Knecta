/**
 * One regeneration flow for the model page (SMQ.16): `start(target)` opens
 * the confirm dialog; confirming starts the run (`POST
 * /semantic-models/:id/runs` with `If-Match`) and opens the run view; closing
 * the run view after the run ended reloads the model, and closing it before
 * shows the run's status on the page until it ends (#816). A run that works when
 * the page opens, after a reload or from another tab, is found and shown too (#822). Every entry point (Datasets tab, failed
 * tables, schema changes) calls the same `start`.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { SemanticModelSource } from '../../../types';
import { isRunLive, listModelRuns } from '../../../services/semanticModelRuns';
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
  /**
   * Starts a run that was confirmed elsewhere (#1341) and opens its view; rejects
   * when it could not start. A run that works already is shown on the page then,
   * never taken for this one: it may have read the context before the change.
   */
  startNow: (request: RegenerationRequest, title: string, version: number) => Promise<void>;
  /** The dialogs; render once. */
  dialogs: ReactNode;
  /** The run whose view was closed while it worked; null when there is none. */
  status: ReactNode;
}

export function useRegenerationFlow({ modelId, modelVersion, failedTables, sources, onFinished, onEndedInBackground }: RegenerationFlowOptions): RegenerationFlow {
  const [target, setTarget] = useState<RegenerationTarget | null>(null);
  /** `hidden`: the run is followed on the page, not in its view. */
  const [run, setRun] = useState<{ id: string; title: string; hidden: boolean } | null>(null);

  useEffect(() => {
    if (!modelId) return undefined;
    let live = true;
    listModelRuns(modelId)
      .then((runs) => {
        const working = runs.find((r) => isRunLive(r.status));
        // One that was started here meanwhile stays
        if (live && working) setRun((r) => r ?? { id: working.id, title: 'A regeneration of this model', hidden: true });
      })
      // The page works without it, and the Run report tab says so itself
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [modelId]);

  const start = useCallback((t: RegenerationTarget) => setTarget(t), []);

  const startNow = useCallback(
    async (request: RegenerationRequest, title: string, version: number) => {
      try {
        const { id } = await createRegenerationRun(modelId, request, version);
        setRun({ id, title, hidden: false });
      } catch (err) {
        const live = runInProgressOf(err);
        if (live) setRun((r) => r ?? { id: live, title: 'A regeneration that was already running', hidden: true });
        throw err;
      }
    },
    [modelId],
  );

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
      setRun({ id, title, hidden: false });
    },
    [modelId, modelVersion, target, sources, failedTables],
  );

  const dialogs = (
    <>
      <RegenerateDialog modelId={modelId} target={target} failedTables={failedTables} sources={sources} onClose={() => setTarget(null)} onConfirm={confirm} />
      <RegenerationRunDialog
        runId={run && !run.hidden ? run.id : null}
        title={run?.title ?? ''}
        onClose={(ended) => {
          if (!ended) return setRun((r) => r && { ...r, hidden: true });
          setRun(null);
          onFinished();
        }}
      />
    </>
  );
  const status = run?.hidden && (
    <RegenerationStatus
      key={run.id}
      runId={run.id}
      title={run.title}
      onOpen={() => setRun({ ...run, hidden: false })}
      onEnded={(end) => {
        setRun(null);
        onFinished();
        onEndedInBackground?.(run.title, end);
      }}
    />
  );
  return { start, startNow, dialogs, status };
}
