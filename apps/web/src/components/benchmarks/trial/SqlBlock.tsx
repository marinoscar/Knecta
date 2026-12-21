// A block of SQL with syntax colours and a 44 px copy button (the trial page's
// reference and generated SQL). The colours are theme tokens (sqlHighlightStyle.ts). Long
// lines wrap; the block never scrolls the page sideways.
import CheckIcon from '@mui/icons-material/Check';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import { Box, IconButton, Tooltip, useTheme } from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import { Light as SyntaxHighlighter } from 'react-syntax-highlighter';
import sql from 'react-syntax-highlighter/dist/esm/languages/hljs/sql';

import { sqlHighlightStyle } from './sqlHighlightStyle';

SyntaxHighlighter.registerLanguage('sql', sql);

export interface SqlBlockProps {
  code: string;
  /** Names the block, and its copy button ("Copy Reference SQL"). */
  label: string;
}

export function SqlBlock({ code, label }: SqlBlockProps) {
  const theme = useTheme();
  const [copied, setCopied] = useState(false);
  const style = useMemo(() => sqlHighlightStyle(theme), [theme]);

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
    <Box sx={{ position: 'relative', minWidth: 0, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden', bgcolor: 'action.hover' }}>
      <Box role="region" aria-label={label} sx={{ minWidth: 0, '& pre': { m: 0 } }}>
        <SyntaxHighlighter
          language="sql"
          style={style}
          wrapLongLines
          customStyle={{ margin: 0, padding: '12px 56px 12px 12px', background: 'transparent', fontSize: '0.8125rem', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
        >
          {code}
        </SyntaxHighlighter>
      </Box>
      <Tooltip title={copied ? 'Copied' : 'Copy'}>
        <IconButton aria-label={`Copy ${label}`} onClick={copy} sx={{ position: 'absolute', top: 4, right: 4, width: 44, height: 44 }}>
          {copied ? <CheckIcon fontSize="small" color="success" /> : <ContentCopyIcon fontSize="small" />}
        </IconButton>
      </Tooltip>
    </Box>
  );
}
