import { Alert, Button } from '@mui/material';
import type { TablePicker } from './useTablePicker';

/** What the last action on the selection led to, with the way back after "Clear all". */
export function SelectionNotice({ picker }: { picker: TablePicker }) {
  const { notice } = picker;
  if (!notice) return null;
  return (
    <Alert
      severity={notice.severity}
      role={notice.severity === 'info' ? 'status' : 'alert'}
      onClose={notice.undo ? undefined : () => picker.setNotice(null)}
      action={
        notice.undo ? (
          <Button color="inherit" size="small" onClick={picker.undoClear} sx={{ minHeight: 44 }}>
            Undo
          </Button>
        ) : undefined
      }
      sx={{ alignItems: 'center', flexShrink: 0, overflowWrap: 'anywhere', '& .MuiAlert-action': { pt: 0 }, '& .MuiAlert-action .MuiIconButton-root': { width: 44, height: 44 } }}
    >
      {notice.text}
    </Alert>
  );
}
