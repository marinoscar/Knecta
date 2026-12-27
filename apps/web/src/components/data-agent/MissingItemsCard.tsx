/**
 * The business items an answer had no data for (#1235), under a refusal and
 * under a partial answer. Built from metadata, never from the answer's text;
 * nothing is drawn when there is no item (`missingItemsOf`).
 */
import { CheckCircleOutline as RecordedIcon } from '@mui/icons-material';
import { Box, Link, Typography } from '@mui/material';
import { useId, type MouseEvent } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import type { DataChatMessage } from '../../types';
import { dataGapsPath, gapDrawerParams } from '../ontologies/data-gaps/dataGapPaths';
import { missingItemsOf, type MissingItem } from './missingItems';

const LEFT_OUT = { column: 'This answer does not show it.', filter: 'This answer is not filtered by it.' } as const;

export interface MissingItemsCardProps {
  metadata: DataChatMessage['metadata'];
  /** Given only where the viewer may open ontologies: the items and the list are links. Never in a shared chat. */
  ontologyId?: string;
  /** Question usage is recorded, so the item counts in the Data gaps tab. */
  recorded?: boolean;
}

// The message selects itself on a click: a link must not reach it.
const stop = (e: MouseEvent) => e.stopPropagation();

function itemPath(ontologyId: string, item: MissingItem): string {
  const [concept, part] = item.name.split('.');
  const params = gapDrawerParams(concept, item.kind ?? (part === undefined ? 'concept' : undefined));
  return `/ontologies/${ontologyId}?${new URLSearchParams(params)}`;
}

export function MissingItemsCard({ metadata, ontologyId, recorded = false }: MissingItemsCardProps) {
  const titleId = useId();
  const missing = missingItemsOf(metadata);
  if (!missing) return null;
  return (
    <Box component="section" aria-labelledby={titleId} data-testid="missing-items" sx={{ mt: 2 }}>
      <Typography id={titleId} variant="subtitle2" component="h3" color="text.secondary">
        {missing.answer === 'refused' ? 'What this question needs' : 'What this answer leaves out'}
      </Typography>
      <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0, mt: 1, display: 'grid', gap: 1 }}>
        {missing.items.map((item) => (
          <Box
            component="li"
            key={item.name}
            sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2, rowGap: 0.5, px: 2, py: 1, border: 1, borderColor: 'divider', borderRadius: 1.5, bgcolor: 'background.default' }}
          >
            <Box sx={{ flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' }}>
              {ontologyId ? (
                <Link component={RouterLink} to={itemPath(ontologyId, item)} onClick={stop} sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, md: 24 }, my: { xs: -0.75, md: 0 }, fontWeight: 500 }}>
                  {item.displayName}
                </Link>
              ) : (
                <Typography component="p" sx={{ fontWeight: 500 }}>
                  {item.displayName}
                </Typography>
              )}
              {item.definition && (
                <Typography variant="body2" color="text.secondary">
                  {item.definition}
                </Typography>
              )}
              {item.leftOut && <Typography variant="body2">{LEFT_OUT[item.leftOut]}</Typography>}
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flex: 'none' }}>
              <Box aria-hidden sx={{ width: 10, height: 10, borderRadius: '50%', border: 2, borderColor: 'text.secondary' }} />
              <Typography variant="body2" component="span">
                No data yet
              </Typography>
            </Box>
          </Box>
        ))}
      </Box>
      {(recorded || ontologyId) && (
        <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2 }}>
          {recorded && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 0.5 }}>
              <RecordedIcon fontSize="small" color="success" aria-hidden />
              <Typography variant="body2">Added to data gaps, so the data team can see it is needed.</Typography>
            </Box>
          )}
          {ontologyId && (
            <Link component={RouterLink} to={dataGapsPath(ontologyId)} onClick={stop} variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, md: 32 } }}>
              See data gaps
            </Link>
          )}
        </Box>
      )}
    </Box>
  );
}
