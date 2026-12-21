import { Box, Button, Typography, useMediaQuery, useTheme } from '@mui/material';
import type { FollowUp } from '../../types';

interface FollowUpSuggestionsProps {
  /** Built in code by the API from the answer's evidence receipt (DA4.22); at most three. */
  followUps: FollowUp[];
  /** Sends the text as the next question, through the normal send path. */
  onSelect: (text: string) => void;
  disabled?: boolean;
}

/**
 * The row of next questions under a completed data answer, just above the
 * question box. Below `sm` the buttons stack full width; targets are 44 px.
 */
export function FollowUpSuggestions({ followUps, onSelect, disabled = false }: FollowUpSuggestionsProps) {
  const theme = useTheme();
  const stacked = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const items = followUps.filter((f) => typeof f?.text === 'string' && f.text.trim().length > 0).slice(0, 3);
  if (items.length === 0) return null;

  return (
    <Box
      component="nav"
      aria-label="Suggested next questions"
      data-testid="follow-up-suggestions"
      sx={{ mt: 1, mb: 1 }}
    >
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
        Ask next
      </Typography>
      <Box
        component="ul"
        sx={{
          listStyle: 'none',
          m: 0,
          p: 0,
          display: 'flex',
          flexDirection: stacked ? 'column' : 'row',
          flexWrap: 'wrap',
          gap: 1,
        }}
      >
        {items.map((f, i) => (
          <Box component="li" key={`${f.kind}-${i}`} sx={{ display: 'flex', width: stacked ? '100%' : 'auto' }}>
            <Button
              variant="outlined"
              color="inherit"
              disabled={disabled}
              data-kind={f.kind}
              onClick={() => onSelect(f.text)}
              sx={{
                minHeight: 44,
                width: stacked ? '100%' : 'auto',
                justifyContent: stacked ? 'flex-start' : 'center',
                textAlign: 'left',
                textTransform: 'none',
                borderRadius: 2,
                borderColor: 'divider',
                bgcolor: 'background.paper',
                px: 2,
                '&:hover': { borderColor: 'primary.main', bgcolor: 'action.hover' },
              }}
            >
              {f.text}
            </Button>
          </Box>
        ))}
      </Box>
    </Box>
  );
}
