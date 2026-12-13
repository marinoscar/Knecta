// A labelled value with a copy button (the MCP URL, an OAuth endpoint, a
// client secret). The value wraps; it never scrolls the page sideways.
import CheckIcon from '@mui/icons-material/Check';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import { Box, IconButton, Tooltip, Typography } from '@mui/material';
import { useEffect, useState } from 'react';

export interface CopyFieldProps {
  label: string;
  value: string;
}

export function CopyField({ label, value }: CopyFieldProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
        {label}
      </Typography>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          pl: 1.5,
          pr: 0.5,
          py: 0.5,
          bgcolor: 'action.hover',
          minWidth: 0,
        }}
      >
        <Typography component="code" sx={{ flexGrow: 1, minWidth: 0, fontFamily: 'monospace', fontSize: '0.875rem', overflowWrap: 'anywhere' }}>
          {value}
        </Typography>
        <Tooltip title={copied ? 'Copied' : 'Copy'}>
          <IconButton aria-label={`Copy ${label}`} onClick={copy} sx={{ width: 44, height: 44, flexShrink: 0 }}>
            {copied ? <CheckIcon fontSize="small" color="success" /> : <ContentCopyIcon fontSize="small" />}
          </IconButton>
        </Tooltip>
      </Box>
    </Box>
  );
}
