/**
 * The "Suggest" button next to Synonyms or Description (SMS.3, mock 01): it
 * opens the suggestion panel. Copper outline while its panel is open.
 */
import { Button } from '@mui/material';
import { AutoAwesome as SuggestIcon } from '@mui/icons-material';
import { useBreakpoint } from '../../../ui';
import type { SuggestionTarget } from '../../../services/semanticModelSuggestions';

export interface SuggestButtonProps {
  target: SuggestionTarget;
  active?: boolean;
  onClick: () => void;
  disabled?: boolean;
}

export function SuggestButton({ target, active = false, onClick, disabled }: SuggestButtonProps) {
  const { isPhone } = useBreakpoint();
  return (
    <Button
      variant="outlined"
      size="small"
      color={active ? 'secondary' : 'primary'}
      startIcon={<SuggestIcon fontSize="small" aria-hidden />}
      onClick={onClick}
      disabled={disabled}
      aria-label={target === 'synonyms' ? 'Suggest synonyms' : 'Suggest a description'}
      aria-expanded={active}
      sx={{ minHeight: isPhone ? 44 : 32, textTransform: 'none', flexShrink: 0 }}
    >
      Suggest
    </Button>
  );
}
