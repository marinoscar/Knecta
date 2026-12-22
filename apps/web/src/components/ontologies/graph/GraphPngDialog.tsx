/**
 * "Download PNG" (#537): what to draw, the size, and whether to add the title
 * and the legend. One dialog for every graph view; `useGraphPng` opens it and
 * makes the file. It says before the download when the text would be too small
 * to read, and afterwards when the file differs from what was asked for.
 */
import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
} from '@mui/material';
import { FileDownloadOutlined as DownloadIcon } from '@mui/icons-material';
import { useBreakpoint } from '../../../ui';
import type { PngArea, PngSize } from './graphPng';

export interface GraphPngChoice {
  area: PngArea;
  size: PngSize;
  includeFrame: boolean;
}

export const DEFAULT_PNG_CHOICE: GraphPngChoice = { area: 'whole', size: '8k', includeFrame: true };

export const SMALL_TEXT_NOTICE =
  'The diagram is large: some text will be very small in the file. For larger text, zoom in on the part you need and choose "Current view only".';

export interface GraphPngDialogProps {
  open: boolean;
  busy: boolean;
  /** The last attempt failed. */
  error: string | null;
  /** The file was saved, but differs from what was asked for. */
  warnings: string[];
  /** What the person should know before downloading with these choices. */
  noticesFor: (choice: GraphPngChoice) => string[];
  onDownload: (choice: GraphPngChoice) => void;
  /** The choices changed: messages about the last attempt no longer apply. */
  onChange?: () => void;
  onClose: () => void;
}

const row = { minHeight: 44, mr: 0 } as const;

export function GraphPngDialog({ open, busy, error, warnings, noticesFor, onDownload, onChange, onClose }: GraphPngDialogProps) {
  const { isPhone } = useBreakpoint();
  const [choice, setChoice] = useState<GraphPngChoice>(DEFAULT_PNG_CHOICE);
  useEffect(() => {
    if (open) setChoice(DEFAULT_PNG_CHOICE);
  }, [open]);
  const change = (next: Partial<GraphPngChoice>) => {
    setChoice((prev) => ({ ...prev, ...next }));
    onChange?.();
  };
  const notices = open && !busy ? noticesFor(choice) : [];
  const saved = warnings.length > 0;

  return (
    <Dialog open={open} onClose={() => !busy && onClose()} fullScreen={isPhone} maxWidth="xs" fullWidth aria-labelledby="graph-png-title">
      <DialogTitle id="graph-png-title">Download PNG</DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <FormControl disabled={busy}>
          <FormLabel id="graph-png-area">What</FormLabel>
          <RadioGroup aria-labelledby="graph-png-area" value={choice.area} onChange={(e) => change({ area: e.target.value as PngArea })}>
            <FormControlLabel value="whole" control={<Radio />} label="Whole diagram" sx={row} />
            <FormControlLabel value="view" control={<Radio />} label="Current view only" sx={row} />
          </RadioGroup>
        </FormControl>
        <FormControl disabled={busy}>
          <FormLabel id="graph-png-size">Size, on the long edge</FormLabel>
          <RadioGroup aria-labelledby="graph-png-size" value={choice.size} onChange={(e) => change({ size: e.target.value as PngSize })}>
            <FormControlLabel value="4k" control={<Radio />} label="4K (3840 px)" sx={row} />
            <FormControlLabel value="8k" control={<Radio />} label="8K (7680 px)" sx={row} />
          </RadioGroup>
        </FormControl>
        <FormControlLabel
          control={<Checkbox checked={choice.includeFrame} disabled={busy} onChange={(e) => change({ includeFrame: e.target.checked })} />}
          label="Include title and legend"
          sx={row}
        />
        {!saved &&
          notices.map((text) => (
            <Alert key={text} severity="info">
              {text}
            </Alert>
          ))}
        {warnings.map((text) => (
          <Alert key={text} severity="warning">
            {text}
          </Alert>
        ))}
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions sx={{ '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose} disabled={busy}>
          {saved ? 'Close' : 'Cancel'}
        </Button>
        <Button
          variant="contained"
          onClick={() => onDownload(choice)}
          disabled={busy}
          startIcon={busy ? <CircularProgress size={16} color="inherit" aria-hidden /> : <DownloadIcon />}
        >
          {busy ? 'Making the picture...' : saved ? 'Download again' : 'Download'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default GraphPngDialog;
