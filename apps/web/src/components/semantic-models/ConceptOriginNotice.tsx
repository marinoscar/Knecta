/** OSL.3: why a table is added to the model, in the flow that adds it and, once saved, the way back. */
import { LinkOutlined as ConceptIcon } from '@mui/icons-material';
import { Alert, Box, Button } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import type { NamedConceptOrigin } from '../../hooks/useConceptOrigin';

export function ConceptNeedsTable({ origin }: { origin: NamedConceptOrigin }) {
  return (
    <Alert severity="info" variant="outlined" icon={<ConceptIcon />} sx={{ overflowWrap: 'anywhere' }}>
      <strong>You need this for the concept {origin.label}</strong> in {origin.ontologyName}.
    </Alert>
  );
}

export function BackToConcept({ origin }: { origin: NamedConceptOrigin }) {
  return (
    <Alert severity="success" variant="outlined" sx={{ mb: 3, overflowWrap: 'anywhere' }}>
      The table was added for the concept {origin.label} in {origin.ontologyName}. Rebuild the ontology there, then choose the table.
      <Box sx={{ mt: 1.5 }}>
        <Button component={RouterLink} to={origin.backTo} variant="contained" sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
          Go back to {origin.label}
        </Button>
      </Box>
    </Alert>
  );
}
