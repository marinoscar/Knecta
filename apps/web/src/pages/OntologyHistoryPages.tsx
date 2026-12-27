// The addresses of a business ontology's history pages (#1176, docs/specs/CHANGE-HISTORY.md).
import { useCallback, useMemo } from 'react';
import { useParams } from 'react-router-dom';

import { businessHistoryPaths } from '../components/history';
import { usePermissions } from '../hooks/usePermissions';
import { getOntology } from '../services/api';
import { getTimelineOfConcept } from '../services/changeHistory';
import { ComparePage, ElementHistoryPage, ElementHistoryRedirect, VersionPage, useSubjectName, type HistoryPageOf } from './historyPages';

function useOntology(): HistoryPageOf {
  const { id = '' } = useParams<{ id: string }>();
  const subject = useMemo(() => ({ layer: 'business', id }) as const, [id]);
  const paths = useMemo(() => businessHistoryPaths(id), [id]);
  const name = useSubjectName(useCallback(() => getOntology(id), [id]));
  const canWrite = usePermissions().hasPermission('ontologies:write');
  return { subject, paths, name, canWrite, canWriteOntologies: canWrite };
}

/** `/ontologies/:id/history/:version` */
export function OntologyVersionPage() {
  return <VersionPage {...useOntology()} />;
}

/** `/ontologies/:id/history/compare?from=&to=` */
export function OntologyComparePage() {
  return <ComparePage {...useOntology()} />;
}

/** `/ontologies/:id/history/elements/:lineageId?version=&page=` */
export function OntologyElementHistoryPage() {
  return <ElementHistoryPage {...useOntology()} />;
}

/** `/ontologies/:id/concepts/:name/history`, from the drawer of a concept. */
export function ConceptHistoryRedirect() {
  const { id = '', name = '' } = useParams<{ id: string; name: string }>();
  const paths = useMemo(() => businessHistoryPaths(id), [id]);
  const read = useCallback(() => getTimelineOfConcept(id, name, { pageSize: 1 }), [id, name]);
  return <ElementHistoryRedirect of={`${id} ${name}`} read={read} paths={paths} />;
}
