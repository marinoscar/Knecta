/**
 * A concept description that copes with any length (BO.10): clamped at four
 * lines with "Show full description"; expanded, it scrolls in place (a
 * maximum height, then a scroll bar) with "Show less", so a 6,000-character
 * description never pushes the drawer's controls off screen.
 */
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Box, Link, Typography } from '@mui/material';
import { KeyboardArrowDown as MoreIcon, KeyboardArrowUp as LessIcon } from '@mui/icons-material';
import { DESCRIPTION_CLAMP_CHARS } from './conceptDetailModel';

/** Lines shown while clamped. */
export const DESCRIPTION_LINES = 4;
/** Height of the expanded description before it scrolls. */
export const DESCRIPTION_MAX_HEIGHT = 320;

export function ConceptDescription({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const long = text.length > DESCRIPTION_CLAMP_CHARS || paragraphs.length > 1;

  // A short text can still wrap past four lines in a narrow drawer: measure it.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    setOverflows(el.scrollHeight > el.clientHeight + 1);
  }, [text, expanded]);

  const clampable = long || overflows;

  return (
    <Box>
      <Box
        id={id}
        ref={ref}
        data-testid="concept-description"
        data-expanded={expanded ? 'true' : 'false'}
        tabIndex={expanded ? 0 : undefined}
        aria-label={expanded ? 'Full description' : undefined}
        sx={
          expanded
            ? { maxHeight: DESCRIPTION_MAX_HEIGHT, overflowY: 'auto', pr: 1, overflowWrap: 'anywhere' }
            : {
                display: '-webkit-box',
                WebkitLineClamp: DESCRIPTION_LINES,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
                overflowWrap: 'anywhere',
              }
        }
      >
        {expanded ? (
          paragraphs.map((p, i) => (
            <Typography key={i} variant="body1" sx={{ mb: i < paragraphs.length - 1 ? 1.5 : 0 }}>
              {p}
            </Typography>
          ))
        ) : (
          <Typography variant="body1" component="span">
            {paragraphs.join(' ')}
          </Typography>
        )}
      </Box>
      {clampable && (
        <Link
          component="button"
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((e) => !e)}
          sx={{ mt: 1, display: 'inline-flex', alignItems: 'center', gap: 0.5, typography: 'body2' }}
        >
          {expanded ? 'Show less' : 'Show full description'}
          {expanded ? <LessIcon fontSize="small" aria-hidden /> : <MoreIcon fontSize="small" aria-hidden />}
        </Link>
      )}
    </Box>
  );
}
