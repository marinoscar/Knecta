// The addresses of a semantic model's history pages (#1174, docs/specs/CHANGE-HISTORY.md).
import { useCallback, useMemo } from 'react';
import { useParams } from 'react-router-dom';

import { useItemAccess } from '../components/access/useItemAccess';
import { modelHistoryPaths } from '../components/history';
import { usePermissions } from '../hooks/usePermissions';
import { getSemanticModel } from '../services/api';
import { getTimelineOfElement } from '../services/changeHistory';
import { ComparePage, ElementHistoryPage, ElementHistoryRedirect, VersionPage, useSubject, type HistoryPageOf } from './historyPages';

function useModel(): HistoryPageOf {
  const { id = '' } = useParams<{ id: string }>();
  const subject = useMemo(() => ({ layer: 'model', id }) as const, [id]);
  const paths = useMemo(() => modelHistoryPaths(id), [id]);
  const model = useSubject(useCallback(() => getSemanticModel(id), [id]));
  const canWrite = useItemAccess('semantic_model', model).canEdit;
  const { hasPermission } = usePermissions();
  return { subject, paths, name: model?.name, canWrite, canWriteOntologies: hasPermission('ontologies:write') };
}

/** `/semantic-models/:id/history/:version` */
export function SemanticModelVersionPage() {
  return <VersionPage {...useModel()} />;
}

/** `/semantic-models/:id/history/compare?from=&to=` */
export function SemanticModelComparePage() {
  return <ComparePage {...useModel()} />;
}

/** `/semantic-models/:id/history/elements/:lineageId?version=&page=` */
export function SemanticModelElementHistoryPage() {
  return <ElementHistoryPage {...useModel()} />;
}

/** `/semantic-models/:id/elements/:elementId/history`, from a panel. */
export function SemanticModelElementHistoryRedirect() {
  const { id = '', elementId = '' } = useParams<{ id: string; elementId: string }>();
  const paths = useMemo(() => modelHistoryPaths(id), [id]);
  const read = useCallback(() => getTimelineOfElement(id, elementId, { pageSize: 1 }), [id, elementId]);
  return <ElementHistoryRedirect of={`${id} ${elementId}`} read={read} paths={paths} />;
}
