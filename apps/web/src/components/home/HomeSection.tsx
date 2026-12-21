import type { ReactNode } from 'react';
import { Box, Button, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

export interface HomeSectionProps {
  /** Section heading, rendered as an `h2`. */
  title: string;
  /** Optional link at the right of the heading. */
  action?: { label: string; to: string };
  children: ReactNode;
  'data-testid'?: string;
}

/** One block of home: a quiet `h2` heading (and a link), then its content. */
export function HomeSection({ title, action, children, ...rest }: HomeSectionProps) {
  const headingId = `home-section-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <Box component="section" aria-labelledby={headingId} data-testid={rest['data-testid']} sx={{ minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, mb: 1, minHeight: 44 }}>
        <Typography id={headingId} variant="subtitle2" component="h2" color="text.secondary" sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
        {action && (
          <Link
            component={RouterLink}
            to={action.to}
            variant="body2"
            underline="hover"
            sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, flex: 'none' }}
          >
            {action.label}
          </Link>
        )}
      </Box>
      {children}
    </Box>
  );
}

/** The outlined box that holds a list of rows, separated by dividers. */
export function HomeListBox({ children }: { children: ReactNode }) {
  return (
    <Box
      component="ul"
      sx={{
        listStyle: 'none',
        m: 0,
        p: 0,
        border: 1,
        borderColor: 'divider',
        borderRadius: 2,
        bgcolor: 'background.paper',
        overflow: 'hidden',
        '& > li + li': { borderTop: 1, borderColor: 'divider' },
      }}
    >
      {children}
    </Box>
  );
}

/** A section that failed to load says so, in one line, with a retry (never a zero). */
export function SectionLoadError({ onRetry }: { onRetry?: () => void }) {
  return (
    <Box
      role="status"
      sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, typography: 'body2', color: 'text.secondary' }}
    >
      <span>Could not load.</span>
      {onRetry && (
        <Button size="small" onClick={onRetry} sx={{ minHeight: 44, px: 1 }}>
          Try again
        </Button>
      )}
    </Box>
  );
}

/** A small round marker; the text next to it always states what it means. */
export function StatusDot({ color }: { color: string }) {
  return (
    <Box
      component="span"
      aria-hidden
      sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: color, flex: 'none', display: 'inline-block' }}
    />
  );
}
