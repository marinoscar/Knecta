import { Box, LinearProgress, Stack, Typography } from '@mui/material';

import type { Ontology } from '../../../types';
import { StatusChip } from '../../../ui';
import { OntologyDeletionStatus } from '../deletion/OntologyDeletionStatus';
import { isOntologyDeleting } from '../deletion/deletionText';
import { isBuildRunning, listLine, ontologyDisplayStatus } from './buildText';

/** An ontology's status in the list: its chip and, for a build that runs or lost a part, how far it is or what is missing; for a deletion, how far it is. */
export function OntologyBuildStatus({ ontology, fullWidth = false }: { ontology: Pick<Ontology, 'name' | 'status' | 'build' | 'deletion'>; fullWidth?: boolean }) {
  const { build } = ontology;
  if (isOntologyDeleting(ontology)) return <OntologyDeletionStatus ontology={ontology} fullWidth={fullWidth} />;
  const chip = <StatusChip status={ontologyDisplayStatus(ontology)} />;
  const line = build ? listLine(build) : null;
  if (!build || !line) return chip;
  const running = isBuildRunning(build);
  return (
    <Box sx={{ width: fullWidth ? '100%' : 210, whiteSpace: 'normal' }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        {chip}
        {running && (
          <Typography component="span" variant="body2" color="primary" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
            {`${build.percent}%`}
          </Typography>
        )}
      </Stack>
      {running && (
        <LinearProgress variant="determinate" value={build.percent} aria-label={`Progress of the build of ${ontology.name}`} sx={{ mt: 1, height: 6, borderRadius: 3 }} />
      )}
      <Typography variant="body2" color="text.secondary" component="p" sx={{ mt: 1 }}>
        {line}
      </Typography>
    </Box>
  );
}
