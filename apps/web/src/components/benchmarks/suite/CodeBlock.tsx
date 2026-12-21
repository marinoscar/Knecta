// A block of SQL with a copy button: a question's reference SQL, or the SQL a
// PostgreSQL administrator runs before Retry. Long lines wrap; the block never
// scrolls the page sideways.
import CheckIcon from '@mui/icons-material/Check';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import { Box, IconButton, Tooltip } from '@mui/material';
import { useEffect, useState } from 'react';

export interface CodeBlockProps {
  code: string;
  /** Names the block for the copy button ("Copy Reference SQL of q01"). */
  label: string;
}

export function CodeBlock({ code, label }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Box sx={{ position: 'relative', minWidth: 0, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'action.hover' }}>
      <Box
        component="pre"
        aria-label={label}
        sx={{ m: 0, p: 1.5, pr: 7, fontFamily: 'monospace', fontSize: '0.8125rem', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 }}
      >
        <code>{code}</code>
      </Box>
      <Tooltip title={copied ? 'Copied' : 'Copy'}>
        <IconButton aria-label={`Copy ${label}`} onClick={copy} sx={{ position: 'absolute', top: 4, right: 4, width: 44, height: 44 }}>
          {copied ? <CheckIcon fontSize="small" color="success" /> : <ContentCopyIcon fontSize="small" />}
        </IconButton>
      </Tooltip>
    </Box>
  );
}
