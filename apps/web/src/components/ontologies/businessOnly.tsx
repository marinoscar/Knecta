/**
 * What the screens of an ontology say when it started from the business and no
 * semantic model is connected (#1229): it has concepts and no data. A view, tab
 * or tool that needs data shows `WaitsForData`; it sends no request, because
 * the API answers those with 409 `ONTOLOGY_NO_SEMANTIC_MODEL`.
 */
import { Alert, AlertTitle, Link, Typography } from '@mui/material';
import { BusinessCenterOutlined as BusinessIcon, HourglassEmptyOutlined as WaitingIcon } from '@mui/icons-material';

import { Link as RouterLink } from 'react-router-dom';

import { EmptyState } from '../../ui';
import type { Ontology } from '../../types';
import { DATA_GAPS_SECTION } from './data-gaps/dataGapPaths';

export { BusinessIcon };

export const BUSINESS_ONLY = 'Business only';
export const NO_DATA_CONNECTED = 'No data connected';
export const STARTS_WITH_DATA = 'Starts when data is connected';

/** Strictly null: an answer without the field says nothing about it. */
export const isBusinessOnly = (ontology: Partial<Pick<Ontology, 'semanticModelId'>> | null | undefined): boolean => ontology?.semanticModelId === null;

/** The name of its semantic model; words for one the reader has no access to. */
export const modelNameOf = ({ semanticModel }: Pick<Ontology, 'semanticModel'>): string | undefined =>
  semanticModel && 'hidden' in semanticModel ? 'No access' : semanticModel?.name;

/** What the person will find there, per area. */
const AREA_TEXT = {
  mapping: 'This view will show which data each concept comes from.',
  physical: 'This view will show the datasets, how they join and the metrics.',
  verified: 'Here you will approve questions and their queries for the Data Agent to learn from.',
  doctor: 'The Doctor will check that the concepts still match the data.',
  concept: 'This tab will show which data the concept comes from.',
} as const;

export function WaitsForData({ area }: { area: keyof typeof AREA_TEXT }) {
  return <EmptyState Icon={WaitingIcon} title={STARTS_WITH_DATA} body={AREA_TEXT[area]} />;
}

/** Above the business views: the model is of use without data. */
export function NoDataNotice() {
  return (
    <Alert
      severity="info"
      role="status"
      data-testid="no-data-notice"
      sx={{
        overflowWrap: 'anywhere',
        py: { xs: 0.25, sm: 0.5 },
        px: { xs: 1.5, sm: 2 },
        '& .MuiAlert-icon': { display: { xs: 'none', sm: 'flex' } },
        '& .MuiAlert-message': { minWidth: 0 },
      }}
    >
      <AlertTitle sx={{ m: 0, typography: { xs: 'subtitle2', sm: 'subtitle1' }, fontWeight: 600 }}>No data is connected yet</AlertTitle>
      <Typography component="p" sx={{ typography: { xs: 'caption', sm: 'body2' }, m: 0 }}>
        The model works without data: you can describe, search and ask about your concepts. What needs data starts when it is connected.
      </Typography>
      <Link component={RouterLink} to={`?section=${DATA_GAPS_SECTION}`} variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 28 } }}>
        See data gaps
      </Link>
    </Alert>
  );
}
