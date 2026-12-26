/**
 * After a restore (#1175; docs/specs/CHANGE-HISTORY.md, "After the restore"):
 * the new version with Undo, the ontologies that need a rebuild, and the
 * verified queries that use what was restored. Nothing here says that a
 * query is valid before it was validated.
 */
import { Alert, AlertTitle, Box, Button, Link, Typography } from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { ApiError, rebuildOntology, validateVerifiedQuery } from '../../services/api';
import type { RestoreImpact } from '../../services/changeHistory';
import { useConfirm } from '../../ui';
import { buildStartError } from '../ontologies/build/buildText';
import { sourceRefusalOf } from '../ontologies/verifiedQuerySource';
import type { HistoryPaths } from './historyPaths';
import { TouchList } from './RestoreFrame';
import { insteadOfUndo, restoredName, restoredThing, unlinkedReminder, type Touch } from './restoreText';
import { SUBJECT_NOUN, num } from './versionSentence';
import type { RestoreOutcome } from './useRestore';

const BUTTON = { minHeight: 44, width: { xs: '100%', sm: 'auto' } } as const;

type Rebuild = { state: 'starting' | 'started' } | { state: 'failed'; message: string };

function OutOfDate({ ontology, version, thing, canWrite }: { ontology: RestoreImpact['ontologiesOutOfDate'][number]; version: number; thing: string; canWrite: boolean }) {
  const confirm = useConfirm();
  const [rebuild, setRebuild] = useState<Rebuild | null>(null);
  const { id, name, builtFromVersion } = ontology;
  const link = (
    <Link component={RouterLink} to={`/ontologies/${id}`}>
      Open the ontology
    </Link>
  );

  const start = async () => {
    const ok = await confirm({
      title: 'Rebuild ontology graph?',
      body: `The graph of "${name}" is deleted and loaded again from the semantic model as it is now. Chats and business concepts are kept. A verified query that does not run any more is disabled. Questions asked while it rebuilds may fail.`,
      confirmLabel: 'Rebuild',
    });
    if (!ok) return;
    setRebuild({ state: 'starting' });
    try {
      await rebuildOntology(id);
      setRebuild({ state: 'started' });
    } catch (err) {
      setRebuild({ state: 'failed', message: buildStartError(err).message });
    }
  };

  if (rebuild?.state === 'started') {
    return (
      <Alert severity="info" variant="outlined" role="status">
        <AlertTitle>Ontology "{name}" is being rebuilt</AlertTitle>
        It runs in the background and also validates its verified queries. {link} to follow it.
      </Alert>
    );
  }
  return (
    <Alert severity="warning" variant="outlined" sx={{ overflowWrap: 'anywhere' }}>
      <AlertTitle>Ontology "{name}" is out of date</AlertTitle>
      <Typography variant="body2">
        {builtFromVersion === null ? 'It was built from an earlier version.' : `It was built from version ${builtFromVersion}.`}{' '}
        {canWrite
          ? `Rebuild it so that the Data Agent uses ${thing} as it is in version ${version}.`
          : `The Data Agent does not use ${thing} as it is in version ${version} until someone who can change ontologies rebuilds it.`}
      </Typography>
      {rebuild?.state === 'failed' && (
        <Typography variant="body2" role="alert" sx={{ mt: 1 }}>
          The rebuild did not start. {rebuild.message} {link}.
        </Typography>
      )}
      {canWrite && (
        <Button variant="contained" color="warning" onClick={() => void start()} disabled={rebuild?.state === 'starting'} sx={{ ...BUTTON, mt: 1.5 }}>
          {rebuild?.state === 'starting' ? 'Starting…' : 'Rebuild ontology'}
        </Button>
      )}
    </Alert>
  );
}

type Query = RestoreImpact['verifiedQueries'][number];
type Validation = { outcome: 'running' | 'passed' | 'disabled' } | { outcome: 'unknown'; message: string };

/** One query after the other: each runs on the data source. Never throws. */
async function validate({ ontologyId, id }: Query): Promise<Validation> {
  try {
    const { validation, item } = await validateVerifiedQuery(ontologyId, id);
    if (validation.ok) return item.status === 'active' ? { outcome: 'passed' } : { outcome: 'disabled' };
    return item.status === 'disabled' ? { outcome: 'disabled' } : { outcome: 'unknown', message: 'It did not run, and is still active.' };
  } catch (err) {
    const refusal = sourceRefusalOf(err);
    // The API disables a query that cannot run on one connection, then says why
    if (refusal && refusal.kind !== 'ambiguous') return { outcome: 'disabled' };
    if (refusal) return { outcome: 'unknown', message: 'Its SQL does not tell which connection it reads. Choose the connection in Verified queries.' };
    return { outcome: 'unknown', message: err instanceof ApiError && err.message ? err.message : 'The API did not answer.' };
  }
}

const OUTCOME: Record<Validation['outcome'], Pick<Touch, 'chip' | 'tone' | 'text'>> = {
  running: { chip: 'Validating…', tone: 'info', text: 'Knecta runs it on the data source.' },
  passed: { chip: 'Passed', tone: 'success', text: 'It ran on the data source.' },
  disabled: { chip: 'Disabled', tone: 'error', text: 'It did not pass, so the Data Agent does not use it any more. Edit it in Verified queries.' },
  unknown: { chip: 'Not validated', tone: 'warning', text: '' },
};

function VerifiedQueries({ queries, canWrite }: { queries: readonly Query[]; canWrite: boolean }) {
  const [results, setResults] = useState<Record<string, Validation>>({});
  const [running, setRunning] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = async () => {
    setRunning(true);
    for (const query of queries) {
      if (!mounted.current) return;
      const show = (v: Validation) => mounted.current && setResults((r) => ({ ...r, [query.id]: v }));
      show({ outcome: 'running' });
      show(await validate(query));
    }
    if (mounted.current) setRunning(false);
  };

  const done = queries.filter((q) => results[q.id] && results[q.id].outcome !== 'running');
  const passed = done.filter((q) => results[q.id].outcome === 'passed').length;
  const finished = done.length === queries.length && !running;
  const ontologies = [...new Set(queries.map((q) => q.ontologyId))];
  const n = queries.length;
  const touches = queries.map((q): Touch => {
    const result = results[q.id];
    const words = result ? OUTCOME[result.outcome] : { chip: 'Not validated', tone: 'default' as const, text: 'Nobody validated it since the restore.' };
    return { key: q.id, title: q.question, ...words, ...(result?.outcome === 'unknown' ? { text: result.message } : {}) };
  });
  return (
    <Alert severity={finished && passed === n ? 'success' : 'info'} variant="outlined" sx={{ '& .MuiAlert-message': { minWidth: 0, flexGrow: 1 } }}>
      <AlertTitle>{n === 1 ? 'A verified query uses what was restored' : `${num(n)} verified queries use what was restored`}</AlertTitle>
      <Typography variant="body2" role="status" sx={{ mb: 1 }}>
        {finished
          ? `${num(passed)} of ${num(n)} passed.`
          : running
            ? `Validated ${num(done.length)} of ${num(n)}.`
            : canWrite
              ? 'The restore did not validate them. Validate them now to see whether they still run.'
              : 'The restore did not validate them. Someone who can change ontologies can do that.'}
      </Typography>
      <TouchList touches={touches} label="Verified queries" />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, mt: 1 }}>
        {canWrite && (
          <Button variant="outlined" onClick={() => void run()} disabled={running} sx={BUTTON}>
            {running ? 'Validating…' : finished ? 'Validate again' : 'Validate now'}
          </Button>
        )}
        {ontologies.map((id, i) => (
          <Link key={id} component={RouterLink} to={`/ontologies/${id}?section=verified`} variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
            {ontologies.length === 1 ? 'Open Verified queries' : `Open Verified queries of ontology ${i + 1}`}
          </Link>
        ))}
      </Box>
    </Alert>
  );
}

/** What still needs a person: from the impact of the restore, after it. */
function reminders({ impact }: RestoreOutcome): string[] {
  const edits = impact.dependents.filter((d) => d.effect === 'needs_edit').map((d) => d.key);
  const { check } = impact;
  return [
    ...(check?.status === 'failed' ? ['Its check failed. Look at it before you accept it.'] : []),
    ...(check?.status === 'inconclusive' ? ['Its check could not finish, so nobody knows whether it works today.'] : []),
    ...(edits.length > 0 ? [`Look at the formula of ${edits.join(', ')}: Knecta could not change ${edits.length === 1 ? 'it' : 'them'} safely.`] : []),
    ...impact.warnings.filter((w) => w.code === 'RELATIONSHIP_NOT_RESTORED').map((w) => w.message),
    ...impact.warnings.filter((w) => w.code === 'LINK_MAPPING_NOT_RESTORED').map(unlinkedReminder),
  ];
}

export interface RestoredNoticeProps {
  outcome: RestoreOutcome;
  paths: HistoryPaths;
  /** `ontologies:write`: rebuild and validate. */
  canWriteOntologies: boolean;
  onUndo: () => void;
  onClose: () => void;
}

/** Takes the focus when it appears: the button that opened the dialog can be gone. Mount it with a new `key` for every restore. */
export function RestoredNotice({ outcome, paths, canWriteOntologies, onUndo, onClose }: RestoredNoticeProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const { layer, element, version, undo, impact } = outcome;
  const noun = SUBJECT_NOUN[layer];
  const thing = element ? restoredThing(element.kind) : `the ${noun}`;
  const title = `${element ? `${restoredName(element)} restored` : `The whole ${noun} is restored`} as version ${version}`;
  const todo = reminders(outcome);

  return (
    <Box ref={ref} tabIndex={-1} role="region" aria-label="Restored" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mb: 2, outline: 'none' }}>
      <Alert severity="success" variant="outlined" onClose={onClose} sx={{ overflowWrap: 'anywhere', '& .MuiAlert-message': { minWidth: 0, flexGrow: 1 } }}>
        <AlertTitle>{title}</AlertTitle>
        <Typography variant="body2">
          Version {version - 1} stays in the history.
          {!undo && element && ` ${insteadOfUndo(element.kind, layer, version)}`}
        </Typography>
        {todo.map((text) => (
          <Typography key={text} variant="body2" sx={{ mt: 0.5 }}>
            {text}
          </Typography>
        ))}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
          {undo && (
            <Button variant="outlined" onClick={onUndo} sx={BUTTON}>
              Undo
            </Button>
          )}
          <Button component={RouterLink} to={paths.version(version)} sx={BUTTON}>
            Open version {version}
          </Button>
        </Box>
      </Alert>
      {impact.ontologiesOutOfDate.map((o) => (
        <OutOfDate key={o.id} ontology={o} version={version} thing={thing} canWrite={canWriteOntologies} />
      ))}
      {impact.verifiedQueries.length > 0 && <VerifiedQueries queries={impact.verifiedQueries} canWrite={canWriteOntologies} />}
    </Box>
  );
}
