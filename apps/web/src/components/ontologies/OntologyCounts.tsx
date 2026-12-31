// What an ontology holds, in one line of its page header (#1508): its concepts,
// those with data, and the semantic model the data comes from. Graph nodes and
// relationships are in the Physical view.
import { Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import type { BusinessCounts } from '../../hooks/useBusinessCounts';
import type { Ontology } from '../../types';
import { formatCount } from './build/buildText';
import { modelNameOf } from './businessOnly';

export interface OntologyCountsProps {
  ontology: Pick<Ontology, 'semanticModel' | 'semanticModelId'>;
  /** Null until known, and when it could not be read: the counts are then left out. */
  counts: BusinessCounts | null;
  /** The reader's role may open semantic models. */
  canReadModels: boolean;
}

export function OntologyCounts({ ontology, counts, canReadModels }: OntologyCountsProps) {
  const { semanticModel, semanticModelId } = ontology;
  const hidden = !!semanticModel && 'hidden' in semanticModel;
  const name = modelNameOf(ontology) || 'Unknown';
  const open = !hidden && canReadModels && !!semanticModelId;
  return (
    <Typography component="p" variant="body2" color="text.secondary" data-testid="ontology-counts" sx={{ width: '100%', minWidth: 0, overflowWrap: 'anywhere' }}>
      {counts && (
        <>
          <strong>{formatCount(counts.total)}</strong> {counts.total === 1 ? 'concept' : 'concepts'} · <strong>{formatCount(counts.withData)}</strong> with data ·{' '}
        </>
      )}
      Data from the semantic model{' '}
      {open ? (
        <Link component={RouterLink} to={`/semantic-models/${semanticModelId}`} sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, verticalAlign: 'middle' }}>
          {name}
        </Link>
      ) : (
        // A model the reader may not open is not named.
        <>{canReadModels || hidden ? name : 'No access'}</>
      )}
    </Typography>
  );
}
