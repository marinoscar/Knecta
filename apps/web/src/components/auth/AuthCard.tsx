import { Box, Card, CardContent, Typography } from '@mui/material';
import type { ReactNode } from 'react';

import { BrandLogo } from '../navigation/BrandLogo';

export interface AuthCardProps {
  /** The page's `h1`, in the display face (theme `h4`). */
  title?: ReactNode;
  subtitle?: ReactNode;
  /** An optional decorative icon between the brand and the title (forgot password). */
  icon?: ReactNode;
  /** The card's widest; 420 px by default. */
  maxWidth?: number;
  children?: ReactNode;
}

/**
 * The frame of a page outside the shell (sign-in, the sign-in callback, device
 * activation): a centred card on the app background, the brand on top.
 */
export function AuthCard({ title, subtitle, icon, maxWidth = 420, children }: AuthCardProps) {
  return (
    <Box
      sx={{
        minHeight: '100dvh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: 'background.default',
        p: 2,
      }}
    >
      <Card sx={{ maxWidth, width: '100%' }}>
        <CardContent sx={{ p: { xs: 3, sm: 4 }, '&:last-child': { pb: { xs: 3, sm: 4 } } }}>
          <Box sx={{ display: 'flex', justifyContent: 'center', mb: 3 }}>
            <BrandLogo />
          </Box>
          {icon && (
            <Box aria-hidden sx={{ display: 'flex', justifyContent: 'center', mb: 2 }}>
              {icon}
            </Box>
          )}
          {(title || subtitle) && (
            <Box sx={{ textAlign: 'center', mb: 4 }}>
              {title && (
                <Typography variant="h4" component="h1" sx={{ fontSize: { xs: '1.625rem', sm: '2.125rem' }, overflowWrap: 'anywhere' }}>
                  {title}
                </Typography>
              )}
              {subtitle && (
                <Typography color="text.secondary" sx={{ mt: 1 }}>
                  {subtitle}
                </Typography>
              )}
            </Box>
          )}
          {children}
        </CardContent>
      </Card>
    </Box>
  );
}
