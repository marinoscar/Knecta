import { useId } from 'react';
import { Box, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { WarningAmberOutlined as WarningIcon } from '@mui/icons-material';

interface AnswerLimitationsProps {
  /** `metadata.caveats` of the message (built in code, never parsed from the answer text). */
  caveats?: string[] | null;
}

/**
 * "Limitations" note under a completed answer (DA4.5, #338): one line per
 * caveat, in the amber note style. Renders nothing when there is none.
 */
export function AnswerLimitations({ caveats }: AnswerLimitationsProps) {
  const titleId = useId();
  const items = (caveats ?? []).filter((c) => typeof c === 'string' && c.trim().length > 0);
  if (items.length === 0) return null;

  return (
    <Box
      component="section"
      aria-labelledby={titleId}
      data-testid="answer-limitations"
      sx={{
        mt: 1.5,
        px: 2,
        py: 1.25,
        borderLeft: 4,
        borderColor: 'warning.main',
        borderRadius: 1,
        bgcolor: (t) => alpha(t.palette.warning.main, t.palette.mode === 'dark' ? 0.14 : 0.08),
      }}
    >
      <Typography
        id={titleId}
        variant="subtitle2"
        component="h3"
        sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600 }}
      >
        <WarningIcon fontSize="small" sx={{ color: 'warning.main' }} aria-hidden />
        Limitations
      </Typography>
      <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 3.5 }}>
        {items.map((caveat, i) => (
          <Typography key={i} component="li" variant="body2" sx={{ mt: 0.25, overflowWrap: 'anywhere' }}>
            {caveat}
          </Typography>
        ))}
      </Box>
    </Box>
  );
}
