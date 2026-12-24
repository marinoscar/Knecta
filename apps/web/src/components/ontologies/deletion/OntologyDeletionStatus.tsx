import { Box, LinearProgress, Stack, Typography } from '@mui/material';

import type { Ontology } from '../../../types';
import { StatusChip } from '../../../ui';
import { deletionDisplayStatus, deletionListLine } from './deletionText';

/** An ontology that is being deleted, in a list: its chip, how far it is and the step. */
export function OntologyDeletionStatus({ ontology, fullWidth = false }: { ontology: Pick<Ontology, 'name' | 'deletion'>; fullWidth?: boolean }) {
  const { deletion } = ontology;
  const chip = <StatusChip status={deletionDisplayStatus(ontology)} />;
  if (!deletion) return chip;
  const color = deletion.status === 'stopped' ? 'error' : 'primary';
  return (
    <Box sx={{ width: fullWidth ? '100%' : 210, whiteSpace: 'normal' }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        {chip}
        <Typography component="span" variant="body2" color={`${color}.main`} sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
          {`${deletion.percent}%`}
        </Typography>
      </Stack>
      <LinearProgress
        variant="determinate"
        color={color}
        value={deletion.percent}
        aria-label={`Progress of the deletion of ${ontology.name}`}
        sx={{ mt: 1, height: 6, borderRadius: 3 }}
      />
      <Typography variant="body2" color="text.secondary" component="p" sx={{ mt: 1 }}>
        {deletionListLine(deletion)}
      </Typography>
    </Box>
  );
}
