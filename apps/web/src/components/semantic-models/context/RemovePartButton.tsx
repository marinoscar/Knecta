/** Takes a part off a generation context: the word (mock 09), or an icon where a phone has no room for it. */
import { Button, IconButton } from '@mui/material';
import { Close as CloseIcon } from '@mui/icons-material';
import { useBreakpoint } from '../../../ui';

export function RemovePartButton({ name, disabled, onRemove }: { name: string; disabled?: boolean; onRemove: () => void }) {
  const { isPhone } = useBreakpoint();
  const label = `Remove ${name}`;
  return isPhone ? (
    <IconButton aria-label={label} disabled={disabled} onClick={onRemove} sx={{ width: 44, height: 44, flex: 'none' }}>
      <CloseIcon fontSize="small" />
    </IconButton>
  ) : (
    <Button aria-label={label} disabled={disabled} onClick={onRemove} sx={{ minHeight: 44, flex: 'none', px: 2, mr: 1 }}>
      Remove
    </Button>
  );
}
