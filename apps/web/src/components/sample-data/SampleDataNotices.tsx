import { Alert, Box, Button, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import type { SampleDataBlocker, SampleDataInUse } from '../../types/sampleData';
import { CodeBlock } from '../benchmarks/suite/CodeBlock';

const TARGET = { minHeight: 44 } as const;

export interface SampleDataBlockerNoticeProps {
  blocker: SampleDataBlocker;
  databaseName: string;
  checking: boolean;
  onCheckAgain: () => void;
}

/** Why the sample cannot be installed yet, with the SQL an administrator runs first. */
export function SampleDataBlockerNotice({ blocker, databaseName, checking, onCheckAgain }: SampleDataBlockerNoticeProps) {
  return (
    <Box sx={{ my: 2 }}>
      <Alert severity="warning" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
        {blocker.code === 'database_exists'
          ? `A database or a login named ${databaseName} exists already, and Knecta did not create it. Nothing was changed. Rename or delete it on the PostgreSQL server, then check again.`
          : 'Knecta may not create a database on its PostgreSQL server yet. Nothing was changed. Ask a PostgreSQL administrator to allow it, then check again.'}
      </Alert>
      {blocker.adminSql && (
        <Box sx={{ mb: 2 }}>
          <Typography variant="body2" sx={{ mb: 1 }}>
            The administrator runs this SQL:
          </Typography>
          <CodeBlock code={blocker.adminSql} label="SQL for a PostgreSQL administrator" />
        </Box>
      )}
      <Button variant="contained" onClick={onCheckAgain} disabled={checking} sx={TARGET}>
        {checking ? 'Checking…' : 'Check again'}
      </Button>
    </Box>
  );
}

/** Why the sample was not removed: what was made from it, each a link to its page. */
export function SampleDataInUseNotice({ inUse, onClose }: { inUse: SampleDataInUse; onClose: () => void }) {
  const items = [
    ...inUse.ontologies.map((o) => ({ ...o, kind: 'ontology', to: `/ontologies/${o.id}` })),
    ...inUse.semanticModels.map((m) => ({ ...m, kind: 'semantic model', to: `/semantic-models/${m.id}` })),
  ];
  return (
    <Alert severity="warning" role="alert" onClose={onClose} sx={{ mb: 2, overflowWrap: 'anywhere' }}>
      Nothing was removed, because something else uses the sample. {items.length > 0 && 'Delete this first:'}
      {items.length > 0 && (
        <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
          {items.map((item) => (
            <li key={item.to}>
              <Link component={RouterLink} to={item.to} color="inherit" sx={{ display: 'inline-flex', alignItems: 'center', ...TARGET }}>
                {item.name}
              </Link>{' '}
              ({item.kind})
            </li>
          ))}
        </Box>
      )}
    </Alert>
  );
}
