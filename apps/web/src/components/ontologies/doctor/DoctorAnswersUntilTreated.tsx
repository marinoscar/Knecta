/**
 * "Data Agent, until treated" on a finding (OD.17, #585): what happens to
 * answers that need the broken element. It depends on the guard
 * `dataAgent.guards.sourceChanges`, which only a reader with
 * `system_settings:read` may see; for anyone else the words hold both ways.
 */
import { useEffect, useState } from 'react';
import { Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { api } from '../../../services/api';
import type { DoctorFinding, DoctorRunSummary } from '../../../services/ontologyDoctor';
import type { SystemSettings } from '../../../types';

const NEEDED_KINDS: DoctorFinding['subject']['kind'][] = ['table', 'column', 'dataset', 'field', 'relationship', 'metric'];

/**
 * True for a breaking finding that names a dataset, field, column,
 * relationship or metric, as the guard reads it (`openBreakingSubjects`).
 */
export function namesNeededElement(f: DoctorFinding): boolean {
  if (f.severity !== 'breaking') return false;
  const { kind, dataset, field } = f.subject;
  const datasets = f.evidence.datasets;
  // A verified query, a concept or the ontology gives the guard nothing, whatever it affects.
  if (!NEEDED_KINDS.includes(kind)) return false;
  return (
    kind === 'dataset' ||
    kind === 'relationship' ||
    kind === 'metric' ||
    ((kind === 'column' || kind === 'field') && !!dataset && !!field) ||
    (kind === 'table' && (!!dataset || (Array.isArray(datasets) && datasets.length > 0))) ||
    f.affects.fields.length > 0 ||
    f.affects.relationships.length > 0 ||
    f.affects.metrics.length > 0
  );
}

/** undefined while it is read; null when this reader cannot know it. */
type Guard = { enabled: boolean; maxAgeHours: number } | null | undefined;

function useSourceChangesGuard(mayRead: boolean): Guard {
  const [guard, setGuard] = useState<Guard>(mayRead ? undefined : null);
  useEffect(() => {
    if (!mayRead) {
      setGuard(null);
      return;
    }
    let current = true;
    api
      .get<SystemSettings>('/system-settings')
      .then((s) => current && setGuard(s.dataAgent?.guards?.sourceChanges ?? null))
      .catch(() => current && setGuard(null));
    return () => {
      current = false;
    };
  }, [mayRead]);
  return guard;
}

const HOUR_MS = 3_600_000;

export function answersText(guard: NonNullable<Guard> | null, checkedAt: string, now: number = Date.now()): string {
  if (!guard) {
    return 'If an administrator has switched this check on and the latest check-up is recent enough, the Data Agent says it cannot answer a question that needs this, and why. Otherwise such a question may fail or give a wrong answer.';
  }
  if (!guard.enabled) {
    return 'The Data Agent does not check this now: a question that needs it may fail or give a wrong answer.';
  }
  if (now - Date.parse(checkedAt) > guard.maxAgeHours * HOUR_MS) {
    return `The latest check-up is older than ${guard.maxAgeHours} hours, so the Data Agent does not use it: a question that needs this may fail or give a wrong answer. A new check-up changes that.`;
  }
  return `A question that needs this is not answered: the Data Agent says why. It does not answer from other data. This holds while the latest check-up is at most ${guard.maxAgeHours} hours old.`;
}

export function DoctorAnswersUntilTreated({ latest, hasPermission }: { latest: DoctorRunSummary; hasPermission: (permission: string) => boolean }) {
  const mayRead = hasPermission('system_settings:read');
  const guard = useSourceChangesGuard(mayRead);
  if (guard === undefined) return null;
  return (
    <>
      <Typography variant="body2" sx={{ pt: { sm: 0.5 }, overflowWrap: 'anywhere' }}>
        {answersText(guard, latest.finishedAt ?? latest.createdAt)}
      </Typography>
      {guard && !guard.enabled && (
        <Link component={RouterLink} to="/admin/settings/ontology-doctor" variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
          Open the settings
        </Link>
      )}
    </>
  );
}
