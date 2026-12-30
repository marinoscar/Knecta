/**
 * An ontology that was built from an earlier state of its semantic model,
 * after a change of the model: what the Data Agent does not use yet, and
 * "Rebuild ontology" (asked first) for who can change ontologies.
 */
import { Alert, AlertTitle, Button, Link, Typography } from '@mui/material';
import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { rebuildOntology } from '../../../services/api';
import type { Ontology, OntologyOutOfDate } from '../../../types';
import { useConfirm } from '../../../ui';
import { buildStartError } from './buildText';

type Rebuild = { state: 'starting' | 'started' } | { state: 'failed'; message: string };

export interface OutOfDateOntologyNoticeProps {
  ontology: OntologyOutOfDate;
  /** What the Data Agent uses after the rebuild, inside a sentence: "the new instructions". */
  waitingFor: string;
  /** `ontologies:write`. */
  canWrite: boolean;
  /** Said in place of the title and the sentence about the Data Agent. */
  text?: { title: string; body: string };
  /** The page follows the build itself: it takes the ontology as the API answered. */
  onStarted?: (ontology: Ontology) => void;
}

export function OutOfDateOntologyNotice({ ontology, waitingFor, canWrite, text, onStarted }: OutOfDateOntologyNoticeProps) {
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
      const next = await rebuildOntology(id);
      setRebuild({ state: 'started' });
      onStarted?.(next);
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
      <AlertTitle>{text ? text.title : `Ontology "${name}" is out of date`}</AlertTitle>
      <Typography variant="body2">
        {text ? (
          text.body
        ) : (
          <>
            {builtFromVersion === null ? 'It was built from an earlier version.' : `It was built from version ${builtFromVersion}.`}{' '}
            {canWrite
              ? `Rebuild it so that the Data Agent uses ${waitingFor}.`
              : `The Data Agent does not use ${waitingFor} until someone who can change ontologies rebuilds it.`}
          </>
        )}
      </Typography>
      {rebuild?.state === 'failed' && (
        <Typography variant="body2" role="alert" sx={{ mt: 1 }}>
          The rebuild did not start. {rebuild.message} {link}.
        </Typography>
      )}
      {canWrite && (
        <Button
          variant="contained"
          color="warning"
          onClick={() => void start()}
          disabled={rebuild?.state === 'starting'}
          sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' }, mt: 1.5 }}
        >
          {rebuild?.state === 'starting' ? 'Starting…' : 'Rebuild ontology'}
        </Button>
      )}
    </Alert>
  );
}

/** The same for the ontologies of others the reader has no access to: a count, no names. */
export function HiddenOutOfDate({ count, waitingFor }: { count: number | undefined; waitingFor: string }) {
  if (!count) return null;
  const one = count === 1;
  return (
    <Alert severity="info" variant="outlined">
      {count.toLocaleString('en-US')} {one ? 'ontology' : 'ontologies'} you cannot see {one ? 'is' : 'are'} out of date too. The Data Agent does not use {waitingFor} there until {one ? 'its' : 'their'}{' '}
      {one ? 'owner rebuilds it' : 'owners rebuild them'}.
    </Alert>
  );
}
