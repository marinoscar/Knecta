/** A finished piece of work on a page: a green mark, what was made, and what to do next (mocks 03 and 09). */
import type { ReactNode } from 'react';
import { Box, Card, Stack, Typography } from '@mui/material';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';

export interface DoneCardProps {
  /** The card's accessible name. */
  label: string;
  title: string;
  line?: ReactNode;
  second?: ReactNode;
  footer?: ReactNode;
  actions: ReactNode;
  children?: ReactNode;
}

export function DoneCard({ label, title, line, second, footer, actions, children }: DoneCardProps) {
  return (
    <Card variant="outlined" component="section" aria-label={label} sx={{ flex: 'none', mb: 2, p: { xs: 2.5, sm: 3.5 } }}>
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, alignItems: { md: 'center' }, gap: 2 }}>
        <Box sx={{ display: 'flex', gap: 2, flex: 1, minWidth: 0 }}>
          <CheckCircleIcon color="success" aria-hidden sx={{ fontSize: 40, flex: 'none' }} />
          <Box sx={{ minWidth: 0 }}>
            {/* The live region wraps the heading: the role on the h2 itself would hide that it is one */}
            <div role="status">
              <Typography component="h2" sx={{ fontSize: { xs: 20, sm: 22 }, fontWeight: 600, lineHeight: 1.3 }}>
                {title}
              </Typography>
            </div>
            {line && (
              <Typography color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
                {line}
              </Typography>
            )}
            {second && (
              <Typography color="text.secondary" variant="body2" sx={{ mt: 0.5 }}>
                {second}
              </Typography>
            )}
          </Box>
        </Box>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', justifyContent: 'flex-end', '& .MuiButton-root': { minHeight: 44 } }}>
          {actions}
        </Stack>
      </Box>
      {children}
      {footer && (
        <Typography color="text.secondary" sx={{ mt: 2.5, pt: 2.5, borderTop: 1, borderColor: 'divider', fontSize: 14 }}>
          {footer}
        </Typography>
      )}
    </Card>
  );
}
