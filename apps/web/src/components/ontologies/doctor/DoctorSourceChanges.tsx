import { Box, Card, Typography } from '@mui/material';
import { ShowAllList } from './ShowAllList';
import type { SourceChanges, SourceTone } from './findingImpact';
import { num, plural } from './findingText';

const COLOR: Record<SourceTone, string> = { removed: 'error.main', new: 'success.main', changed: 'warning.main', unknown: 'text.secondary' };

/** "What changed in the source": the removed, changed or new objects, each with its word. */
export function DoctorSourceChanges({ heading, changes, more, note }: SourceChanges) {
  return (
    <Card variant="outlined" component="section" aria-labelledby="doctor-source" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Typography id="doctor-source" variant="h6" component="h3" sx={{ mb: 1.5 }}>
        {heading}
      </Typography>
      <ShowAllList
        items={changes}
        what={plural(changes.length, 'change')}
        label={heading}
        sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}
        render={(c, i) => (
          <Box
            component="li"
            key={i}
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: '7rem minmax(0, 1fr)' },
              columnGap: 2,
              rowGap: 0.5,
              alignItems: 'baseline',
              px: 2,
              py: 1.5,
              border: 1,
              borderColor: 'divider',
              borderRadius: 1,
              bgcolor: 'background.default',
            }}
          >
            <Typography variant="body2" sx={{ color: COLOR[c.tone], fontWeight: 600 }}>
              {c.word}
            </Typography>
            <Box sx={{ minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1.5, rowGap: 0.5 }}>
              <Typography component="code" variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere', minWidth: 0 }}>
                {c.name}
              </Typography>
              {c.detail && (
                <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere', minWidth: 0 }}>
                  {c.detail}
                </Typography>
              )}
            </Box>
          </Box>
        )}
      />
      {more > 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          And {num(more)} more that the check-up does not name.
        </Typography>
      )}
      {note && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5, maxWidth: '80ch', overflowWrap: 'anywhere' }}>
          {note}
        </Typography>
      )}
    </Card>
  );
}
