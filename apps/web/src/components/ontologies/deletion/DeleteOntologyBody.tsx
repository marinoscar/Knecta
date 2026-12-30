import { Alert, Box, Skeleton, Typography } from '@mui/material';
import { useEffect, useState, type ReactNode } from 'react';

import { getOntologyDeletionPreview } from '../../../services/api';
import type { Ontology, OntologyDeletionPreview } from '../../../types';
import { isBusinessOnly } from '../businessOnly';
import { formatCount } from '../build/buildText';
import { UNCOUNTED_LINES, deletionIntro, deletionLines, type DeletionLine } from './deletionText';

const NUMBER_WIDTH = { xs: 48, sm: 64 };

/**
 * What the confirmation of a deletion says (#750). It is there at once; the
 * counts fill in when the API answers. When they cannot be loaded it names the
 * same things without numbers, and the person can still go on.
 */
export function DeleteOntologyBody({ ontology }: { ontology: Pick<Ontology, 'id' | 'name' | 'semanticModel'> & Partial<Pick<Ontology, 'semanticModelId'>> }) {
  /** Undefined while it loads, null when it could not be loaded. */
  const [preview, setPreview] = useState<OntologyDeletionPreview | null | undefined>(undefined);
  useEffect(() => {
    let current = true;
    getOntologyDeletionPreview(ontology.id).then(
      (next) => current && setPreview(next ?? null),
      () => current && setPreview(null),
    );
    return () => {
      current = false;
    };
  }, [ontology.id]);

  const loading = preview === undefined;
  const lines = preview ? deletionLines(preview) : UNCOUNTED_LINES;
  const model = preview?.semanticModel?.name ?? ontology.semanticModel?.name;
  const businessOnly = isBusinessOnly(ontology);
  /** A model this person has no access to: they cannot build another ontology from it. */
  const modelHidden = [preview?.semanticModel, ontology.semanticModel].some((m) => !!m && 'hidden' in m);
  /** Without one number there is no column for them. */
  const numbered = lines.some((l) => l.count !== null);

  return (
    <Box sx={{ overflowWrap: 'anywhere' }}>
      <Typography color="text.secondary">{deletionIntro(preview)}</Typography>
      {preview?.blockedBy === 'ONTOLOGY_BUILDING' && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          A build of this ontology is running. You can delete it when the build ends.
        </Alert>
      )}

      <Heading color="error.main">Deleted for good</Heading>
      {loading ? (
        <Box role="status" aria-label="Counting what will be deleted" aria-busy="true">
          {UNCOUNTED_LINES.map((l) => (
            <Box key={l.key} sx={{ py: 1.25, borderBottom: 1, borderColor: 'divider' }}>
              <Skeleton variant="text" width="60%" />
              <Skeleton variant="text" width="80%" />
            </Box>
          ))}
        </Box>
      ) : (
        <>
          {preview === null && (
            <Typography variant="body2" role="status" sx={{ mb: 0.5 }}>
              The counts could not be loaded. These go all the same:
            </Typography>
          )}
          {lines.length > 0 ? (
            <Box component="ul" aria-label="Deleted for good" sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {lines.map((line) => (
                <Line key={line.key} line={line} numbered={numbered} />
              ))}
            </Box>
          ) : (
            <Typography variant="body2">Only the ontology itself: it has no chats, business concepts, verified queries, data graph or check-ups.</Typography>
          )}
        </>
      )}

      <Heading color="success.main">Not touched</Heading>
      <Typography variant="body2">
        {businessOnly
          ? 'Your semantic models, connections and data: this ontology used none of them. You cannot get this ontology back.'
          : modelHidden
            ? 'The semantic model it was built from, its connections and the data in your warehouse. You cannot get this ontology back.'
            : `The semantic model${model ? ` “${model}”` : ''}, its connections and the data in your warehouse. You can create a new ontology from the model, but not get this one back.`}
      </Typography>
    </Box>
  );
}

function Heading({ color, children }: { color: string; children: ReactNode }) {
  return (
    <Typography component="h3" variant="body2" color={color} sx={{ mt: 2.5, mb: 0.75, fontWeight: 700 }}>
      {children}
    </Typography>
  );
}

function Line({ line, numbered }: { line: DeletionLine; numbered: boolean }) {
  return (
    <Box component="li" sx={{ display: 'flex', gap: 2, py: 1, borderBottom: 1, borderColor: 'divider', '&:last-of-type': { borderBottom: 0 } }}>
      {numbered && (
        <Typography component="span" sx={{ flex: 'none', width: NUMBER_WIDTH, textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
          {line.count === null ? '' : formatCount(line.count)}{' '}
        </Typography>
      )}
      <Box sx={{ minWidth: 0 }}>
        <Typography component="span" sx={{ display: 'block' }}>
          {line.text}
        </Typography>
        {line.detail && (
          <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block' }}>
            {line.detail}
          </Typography>
        )}
      </Box>
    </Box>
  );
}
