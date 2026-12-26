// The history pages of a semantic model (#1174, docs/specs/CHANGE-HISTORY.md):
// one version, two versions compared, and one element through time. The views
// are shared with the business layer; these give them the addresses.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';

import { CompareView, ElementHistoryView, HistoryProblem, RestoreElementButton, RestoreEntryButton, VersionView, modelHistoryPaths, useElementPlace, useRestore, type ElementHistoryPlace } from '../components/history';
import { useHistoryRead } from '../components/history/useHistoryRead';
import { usePermissions } from '../hooks/usePermissions';
import { getSemanticModel } from '../services/api';
import { getTimelineOfElement } from '../services/changeHistory';
import { CardSkeleton, EmptyState, PageContainer, PageHeader } from '../ui';

/** Whole numbers from 1; null for anything else. */
const versionIn = (text: string | null | undefined): number | null => (text && /^[1-9]\d{0,8}$/.test(text) ? Number(text) : null);

function useModel() {
  const { id = '' } = useParams<{ id: string }>();
  const subject = useMemo(() => ({ layer: 'model', id }) as const, [id]);
  const paths = useMemo(() => modelHistoryPaths(id), [id]);
  const [name, setName] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    setName(undefined);
    getSemanticModel(id)
      .then((model) => {
        if (!cancelled) setName(model.name);
      })
      // The pages work without the name.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [id]);
  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('semantic_models:write');
  const restore = useRestore({ subject, paths, canWrite, canWriteOntologies: hasPermission('ontologies:write') });
  return { subject, paths, name, canWrite, restore };
}

/** `/semantic-models/:id/history/:version` */
export function SemanticModelVersionPage() {
  const { subject, paths, name, canWrite, restore } = useModel();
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

/** `/semantic-models/:id/history/compare?from=&to=` */
export function SemanticModelComparePage() {
  const { subject, paths, name } = useModel();
  const [params, setParams] = useSearchParams();
  const [place, setPlace] = useElementPlace();
  const onVersions = useCallback((from: number, to: number) => setParams({ from: String(from), to: String(to) }, { replace: true }), [setParams]);
  return (
    <PageContainer width="wide">
      <CompareView subject={subject} subjectName={name} from={versionIn(params.get('from'))} to={versionIn(params.get('to'))} onVersions={onVersions} paths={paths} place={place} onPlace={setPlace} />
    </PageContainer>
  );
}

/** `/semantic-models/:id/history/elements/:lineageId?version=&page=` */
export function SemanticModelElementHistoryPage() {
  const { subject, paths, name, restore } = useModel();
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

/** `/semantic-models/:id/elements/:elementId/history`, from a panel: finds the lineage and goes on. */
export function SemanticModelElementHistoryRedirect() {
  const { id = '', elementId = '' } = useParams<{ id: string; elementId: string }>();
  const paths = useMemo(() => modelHistoryPaths(id), [id]);
  const read = useCallback(() => getTimelineOfElement(id, elementId, { pageSize: 1 }), [id, elementId]);
  const { data, loading, error, reload } = useHistoryRead(`${id} ${elementId}`, read);
  if (data) return <Navigate to={paths.element(data.lineageId)} replace />;
  return (
    <PageContainer width="wide">
      <PageHeader title="Element history" back={{ to: paths.list, label: 'History' }} />
      {error !== null && <HistoryProblem error={error} listPath={paths.list} onRetry={reload} />}
      {loading && <CardSkeleton rows={6} />}
    </PageContainer>
  );
}
