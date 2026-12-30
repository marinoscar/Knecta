// The history pages of a subject (#1174, #1176; docs/specs/CHANGE-HISTORY.md):
// one version, two versions compared, one element through time, and the way to
// it from a panel that knows no lineage. The pages of a semantic model and of
// a business ontology give them the subject, its addresses and permissions.
import { useCallback, useEffect, useState } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';

import { CompareView, ElementHistoryView, HistoryProblem, RestoreElementButton, RestoreEntryButton, VersionView, useElementPlace, useRestore, type ElementHistoryPlace, type HistoryPaths } from '../components/history';
import { useHistoryRead } from '../components/history/useHistoryRead';
import type { HistorySubject, HistoryTimeline } from '../services/changeHistory';
import { CardSkeleton, EmptyState, PageContainer, PageHeader } from '../ui';

/** Whole numbers from 1; null for anything else. */
export const versionIn = (text: string | null | undefined): number | null => (text && /^[1-9]\d{0,8}$/.test(text) ? Number(text) : null);

export interface HistoryPageOf {
  subject: HistorySubject;
  paths: HistoryPaths;
  /** The name of the model or ontology, once it is known. */
  name?: string;
  canWrite: boolean;
  /** `ontologies:write`. */
  canWriteOntologies: boolean;
}

/** The subject, for its name and the reader's level on it. `read` must be stable. The pages work without it: read only. */
export function useSubject<T>(read: () => Promise<T>): T | null {
  const [found, setFound] = useState<T | null>(null);
  useEffect(() => {
    let cancelled = false;
    setFound(null);
    read()
      .then((subject) => {
        if (!cancelled) setFound(subject);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [read]);
  return found;
}

/** One version: `:version`, `?element=&page=` */
export function VersionPage({ subject, paths, name, ...permissions }: HistoryPageOf) {
  const { canWrite } = permissions;
  const restore = useRestore({ subject, paths, ...permissions });
  const version = versionIn(useParams<{ version: string }>().version);
  const [place, setPlace] = useElementPlace();
  return (
    <PageContainer width="wide">
      {restore.notice}
      {version === null ? (
        <EmptyState title="There is no such version" action={{ key: 'list', label: 'Open the history', to: paths.list }} />
      ) : (
        <VersionView
          subject={subject}
          subjectName={name}
          version={version}
          paths={paths}
          place={place}
          onPlace={setPlace}
          canWrite={canWrite}
          actions={(v) => [restore.wholeAction(v)]}
          renderElementAction={(element, v) => <RestoreElementButton key={element.lineageId} element={element} version={v} restore={restore} />}
          reloadKey={restore.reloadKey}
        />
      )}
      {restore.dialog}
    </PageContainer>
  );
}

/** Two versions: `?from=&to=&element=&page=` */
export function ComparePage({ subject, paths, name }: HistoryPageOf) {
  const [params, setParams] = useSearchParams();
  const [place, setPlace] = useElementPlace();
  const onVersions = useCallback((from: number, to: number) => setParams({ from: String(from), to: String(to) }, { replace: true }), [setParams]);
  return (
    <PageContainer width="wide">
      <CompareView subject={subject} subjectName={name} from={versionIn(params.get('from'))} to={versionIn(params.get('to'))} onVersions={onVersions} paths={paths} place={place} onPlace={setPlace} />
    </PageContainer>
  );
}

/** One element: `:lineageId`, `?version=&page=` */
export function ElementHistoryPage({ subject, paths, name, ...permissions }: HistoryPageOf) {
  const restore = useRestore({ subject, paths, ...permissions });
  const { lineageId = '' } = useParams<{ lineageId: string }>();
  const [params, setParams] = useSearchParams();
  const place: ElementHistoryPlace = { page: versionIn(params.get('page')) ?? 1, version: versionIn(params.get('version')) };
  const onPlace = useCallback(
    (change: Partial<ElementHistoryPlace>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(change)) {
            if (value === null || (key === 'page' && value === 1)) next.delete(key);
            else next.set(key, String(value));
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  return (
    <PageContainer width="wide">
      {restore.notice}
      <ElementHistoryView
        subject={subject}
        subjectName={name}
        lineageId={lineageId}
        paths={paths}
        place={place}
        onPlace={onPlace}
        renderEntryAction={(entry, timeline) => <RestoreEntryButton entry={entry} timeline={timeline} restore={restore} />}
        canRestore={restore.canRestore}
        reloadKey={restore.reloadKey}
      />
      {restore.dialog}
    </PageContainer>
  );
}

/** From a panel: finds the lineage of an element and goes on to its history. `read` must be stable. */
export function ElementHistoryRedirect({ of, read, paths }: { of: string; read: () => Promise<HistoryTimeline>; paths: HistoryPaths }) {
  const { data, loading, error, reload } = useHistoryRead(of, read);
  if (data) return <Navigate to={paths.element(data.lineageId)} replace />;
  return (
    <PageContainer width="wide">
      <PageHeader title="Element history" back={{ to: paths.list, label: 'History' }} />
      {error !== null && <HistoryProblem error={error} listPath={paths.list} onRetry={reload} />}
      {loading && <CardSkeleton rows={6} />}
    </PageContainer>
  );
}
