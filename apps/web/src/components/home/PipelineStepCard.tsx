import { ReactNode } from 'react';
import { Box, Card, CardActionArea, Skeleton, Typography, alpha } from '@mui/material';

interface PipelineStepCardProps {
  icon: ReactNode;
  count: number;
  label: string;
  /** A palette colour (`theme.palette.<x>.main`): tints the icon. */
  accentColor: string;
  onClick: () => void;
  isLoading?: boolean;
}

/** One stage of the pipeline: an icon, a count and what it counts. Opens the stage's page. */
export function PipelineStepCard({
  icon,
  count,
  label,
  accentColor,
  onClick,
  isLoading = false,
}: PipelineStepCardProps) {
  return (
    <Card
      variant="outlined"
      sx={{
        height: '100%',
        transition: 'border-color 120ms',
        '&:hover': { borderColor: accentColor },
      }}
    >
      <CardActionArea onClick={onClick} sx={{ p: 2, height: '100%' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: { xs: 1.5, sm: 2 }, minWidth: 0 }}>
          <Box
            aria-hidden
            sx={{
              bgcolor: alpha(accentColor, 0.12),
              color: accentColor,
              borderRadius: 1,
              width: 40,
              height: 40,
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              '& svg': { fontSize: 22 },
            }}
          >
            {icon}
          </Box>
          <Box sx={{ minWidth: 0 }}>
            {isLoading ? (
              <>
                <Skeleton variant="text" width={48} height={36} />
                <Skeleton variant="text" width={80} height={20} />
              </>
            ) : (
              <>
                <Typography variant="h5" component="p" fontWeight={600} lineHeight={1.2}>
                  {count}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  {label}
                </Typography>
              </>
            )}
          </Box>
        </Box>
      </CardActionArea>
    </Card>
  );
}
