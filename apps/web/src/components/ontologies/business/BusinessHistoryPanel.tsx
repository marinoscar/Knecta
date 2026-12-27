/**
 * The History tab of an ontology (#1176; docs/specs/CHANGE-HISTORY.md, "The
 * business ontology"): the shared list of versions, and the panel of the one
 * in the address (`?section=history&version=<n>&lineage=<concept>`).
 */
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

import { RestorableHistory, businessHistoryPaths } from '../../history';
import { VersionPanel } from './VersionPanel';

export interface BusinessHistoryPanelProps {
  ontologyId: string;
  /** `ontologies:write`: restore. */
  canWrite: boolean;
  /** Another one reads the list again: the layer changed on this page. */
  reloadKey: number;
  /** The page reads what else it shows, and passes another `reloadKey`. */
  onRestored: () => void;
}

export default function BusinessHistoryPanel({ ontologyId, canWrite, reloadKey, onRestored }: BusinessHistoryPanelProps) {
  const [params, setParams] = useSearchParams();
  const subject = useMemo(() => ({ layer: 'business', id: ontologyId }) as const, [ontologyId]);
  const paths = useMemo(() => businessHistoryPaths(ontologyId), [ontologyId]);
  const asked = params.get('version');
  const version = asked && /^[1-9]\d{0,8}$/.test(asked) ? Number(asked) : null;

  /** The list keeps its filters and page behind the panel. */
  const viewPath = (of: number) => {
    const next = new URLSearchParams(params);
    next.set('version', String(of));
    next.delete('lineage');
    return `?${next}`;
  };
  const change = useCallback(
    (lineage: string | null) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('lineage');
          if (lineage) next.set('lineage', lineage);
          else next.delete('version');
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const close = useCallback(() => change(null), [change]);

  return (
    <RestorableHistory
      subject={subject}
      paths={paths}
      reloadKey={reloadKey}
      canWrite={canWrite}
      canWriteOntologies={canWrite}
      // What the restore did is said above the list
      onRestored={() => {
        close();
        onRestored();
      }}
      viewPath={viewPath}
      selected={version}
      panel={(restore) => <VersionPanel subject={subject} paths={paths} version={version} lineage={params.get('lineage')} onLineage={change} onClose={close} restore={restore} />}
    />
  );
}
