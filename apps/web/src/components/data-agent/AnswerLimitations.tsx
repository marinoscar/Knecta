import { useId, useState } from 'react';
import type { MouseEvent } from 'react';
import { Box, ButtonBase, Collapse, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { ExpandMore as ExpandMoreIcon, WarningAmberOutlined as WarningIcon } from '@mui/icons-material';

/** The panel starts open up to this many limitations, and collapsed above it. */
const OPEN_UP_TO = 3;

interface AnswerLimitationsProps {
  /** `metadata.caveats` of the message (built in code, never parsed from the answer text). */
  caveats?: string[] | null;
}

/**
 * "Limitations (n)" note under a completed answer (DA4.5, #338): one line per
 * caveat, in the amber note style. Renders nothing when there is none.
 *
 * The heading is a button that shows or hides the list (#556). A short list
 * starts open and a long one collapsed; caveats can arrive after mount, so the
 * default follows the current count until the user makes a choice.
 */
export function AnswerLimitations({ caveats }: AnswerLimitationsProps) {
  const titleId = useId();
  const listId = useId();
  const [choice, setChoice] = useState<boolean | null>(null);

  const items = (caveats ?? []).filter((c) => typeof c === 'string' && c.trim().length > 0);
  if (items.length === 0) return null;

  const open = choice ?? items.length <= OPEN_UP_TO;

  // The message card selects itself on click: toggling must not reach it.
  const handleToggle = (e: MouseEvent) => {
    e.stopPropagation();
    setChoice(!open);
  };

  return (
    <Box
      component="section"
      aria-labelledby={titleId}
      data-testid="answer-limitations"
      sx={{
        mt: 1.5,
        borderLeft: 4,
        borderColor: 'warning.main',
        borderRadius: 1,
        bgcolor: (t) => alpha(t.palette.warning.main, t.palette.mode === 'dark' ? 0.14 : 0.08),
      }}
    >
      <Typography id={titleId} variant="subtitle2" component="h3" sx={{ fontWeight: 600 }}>
        <ButtonBase
          onClick={handleToggle}
          aria-expanded={open}
          aria-controls={listId}
          sx={{
            display: 'flex',
            justifyContent: 'flex-start',
            gap: 1,
            width: '100%',
            minHeight: 44,
            px: 2,
            font: 'inherit',
            letterSpacing: 'inherit',
            textAlign: 'left',
            borderRadius: 1,
            '&:hover': { bgcolor: 'action.hover' },
            '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main', outlineStyle: 'solid', outlineOffset: -2 },
          }}
        >
          <WarningIcon fontSize="small" sx={{ color: 'warning.main' }} aria-hidden />
          {`Limitations (${items.length})`}
          <ExpandMoreIcon
            fontSize="small"
            aria-hidden
            sx={{
              ml: 'auto',
              color: 'text.secondary',
              transform: open ? 'rotate(180deg)' : 'none',
              transition: (t) => t.transitions.create('transform', { duration: t.transitions.duration.shortest }),
              '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
            }}
          />
        </ButtonBase>
      </Typography>
      {/* Always mounted, so aria-controls has a target while the list is not. */}
      <Box id={listId}>
        <Collapse in={open} unmountOnExit>
          <Box component="ul" sx={{ m: 0, pl: 5.5, pr: 2, pb: 1.25 }}>
            {items.map((caveat, i) => (
              <Typography key={i} component="li" variant="body2" sx={{ mt: 0.25, overflowWrap: 'anywhere' }}>
                {caveat}
              </Typography>
            ))}
          </Box>
        </Collapse>
      </Box>
    </Box>
  );
}
