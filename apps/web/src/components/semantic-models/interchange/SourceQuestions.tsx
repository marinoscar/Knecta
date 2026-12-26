/** The frame of "Which connection is each source?" and one row of it: a source of the document, and beside it what is chosen for it. */
import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';

const NAMES_SHOWN = 5;

export function datasetsText(datasets: string[]): string {
  const more = datasets.length - NAMES_SHOWN;
  return `${datasets.length === 1 ? 'Dataset' : `${datasets.length.toLocaleString('en-US')} datasets:`} ${datasets.slice(0, NAMES_SHOWN).join(', ')}${more > 0 ? ` and ${more.toLocaleString('en-US')} more` : ''}`;
}

export function SourceQuestions({ intro, children }: { intro: string; children: ReactNode }) {
  return (
    <Box component="section" aria-labelledby="import-sources-title" sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2, display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Box>
        <Typography id="import-sources-title" component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
          Which connection is each source?
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {intro}
        </Typography>
      </Box>
      {children}
    </Box>
  );
}

export interface SourceQuestionProps {
  /** The source as the document names it; null for datasets that name none. */
  name: string | null;
  datasets: string[];
  /** What else the document says of it. */
  note?: string;
  /** Several fields beside it: the row starts at the top, under a line of its own. */
  tall?: boolean;
  children: ReactNode;
}

export function SourceQuestion({ name, datasets, note, tall = false, children }: SourceQuestionProps) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, gap: { xs: 1.5, sm: 2 }, alignItems: tall ? 'start' : 'center', ...(tall ? { borderTop: 1, borderColor: 'divider', pt: 2 } : {}) }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body1" sx={{ fontFamily: name === null ? undefined : 'monospace', overflowWrap: 'anywhere' }}>
          {name ?? 'No source named'}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {datasetsText(datasets)}
        </Typography>
        {note && (
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {note}
          </Typography>
        )}
      </Box>
      {children}
    </Box>
  );
}
