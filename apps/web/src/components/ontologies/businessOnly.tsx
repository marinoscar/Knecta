/**
 * What the screens of an ontology say when it started from the business and no
 * semantic model is connected (#1229): it has concepts and no data. A view, tab
 * or tool that needs data shows `WaitsForData`; it sends no request, because
 * the API answers those with 409 `ONTOLOGY_NO_SEMANTIC_MODEL`.
 */
import { BusinessCenterOutlined as BusinessIcon, HourglassEmptyOutlined as WaitingIcon } from '@mui/icons-material';

import { EmptyState } from '../../ui';
import type { Ontology } from '../../types';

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
