/**
 * The small "Context" button (SMS.3, mocks 01, 04, 05): an outlined pill
 * 32 px high on a desktop and 44 px on a phone (touch target). A copper dot
 * shows that the context was changed for the current request only. It opens
 * `GenerationContextDialog`; the model header, the suggestion panel, the
 * regenerate dialog and the bulk suggestions (SMS.4) all use it.
 */
import { Box, Button } from '@mui/material';
import { DescriptionOutlined as ContextIcon } from '@mui/icons-material';
import { useBreakpoint } from '../../../ui';

export interface ContextButtonProps {
  onClick: () => void;
  /** The context differs from the model's for this request: copper dot. */
  overridden?: boolean;
  disabled?: boolean;
  label?: string;
}

export function ContextButton({ onClick, overridden = false, disabled, label = 'Context' }: ContextButtonProps) {
  const { isPhone } = useBreakpoint();
  return (
    <Button
      variant="outlined"
      color="inherit"
      size="small"
      onClick={onClick}
      disabled={disabled}
      aria-label={overridden ? `${label}, changed for this request` : label}
      startIcon={<ContextIcon fontSize="small" aria-hidden />}
      endIcon={
        overridden ? (
          <Box component="span" data-testid="context-override-dot" aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'secondary.main', display: 'inline-block' }} />
        ) : undefined
      }
      sx={{
        borderRadius: 999,
        minHeight: isPhone ? 44 : 32,
        height: isPhone ? 44 : 32,
        px: 1.5,
        textTransform: 'none',
        borderColor: 'divider',
        color: 'text.primary',
        whiteSpace: 'nowrap',
        flexShrink: 0,
        '& .MuiButton-startIcon': { mr: 0.75 },
        '& .MuiButton-endIcon': { ml: 0.75 },
      }}
    >
      {label}
    </Button>
  );
}
