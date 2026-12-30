/** What a login lacks to read the query history, and the text to send to an administrator (#1349). Knecta shows it and never runs it. */
import { useId, useState, type ReactNode } from 'react';
import { Box, Button, Collapse, Typography } from '@mui/material';
import { CodeBlock } from '../benchmarks/suite/CodeBlock';

export interface QueryHistoryPermissionProps {
  /** Null: there is nothing to show, only `children`. */
  grantSql: string | null;
  connectionName: string;
  /** The sentence before the button. */
  children: ReactNode;
}

export function QueryHistoryPermission({ grantSql, connectionName, children }: QueryHistoryPermissionProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <Box sx={{ minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
        {children}
        {grantSql && (
          <Button size="small" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={id} aria-label={`${open ? 'Hide' : 'Show'} what to ask for: ${connectionName}`} sx={{ minHeight: 44, flexShrink: 0 }}>
            {open ? 'Hide what to ask for' : 'Show what to ask for'}
          </Button>
        )}
      </Box>
      {grantSql && (
        <Collapse in={open} id={id} unmountOnExit>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            Send this to an administrator of the data source. Knecta never runs it.
          </Typography>
          <CodeBlock code={grantSql} label={`Permission for ${connectionName}`} />
        </Collapse>
      )}
    </Box>
  );
}
