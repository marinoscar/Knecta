/** What is wrong with a connection, on its card in "Connections" and in "Tables". */
import type { ReactNode } from 'react';
import { Box, Button, Typography } from '@mui/material';
import type { CatalogConnection } from '../../../services/catalog';
import type { TablePicker } from './useTablePicker';

interface ProblemAction {
  label: string;
  /** Whose problem it is, for a screen reader. */
  name: string;
  busy: boolean;
  onClick: () => void;
}

/** What is wrong with a source, under its button: a button holds no other button. */
export function SourceProblem({ tone, action, children }: { tone: string; action: ProblemAction | false; children: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, px: 2, pb: 1, mt: -1, minWidth: 0 }}>
      <Typography role="status" variant="body2" sx={{ flex: '1 1 160px', minWidth: 0, color: tone, overflowWrap: 'anywhere' }}>
        {children}
      </Typography>
      {action && (
        <Button size="small" disabled={action.busy} aria-label={`${action.label}: ${action.name}`} onClick={action.onClick} sx={{ minHeight: 44, flexShrink: 0 }}>
          {action.label}
        </Button>
      )}
    </Box>
  );
}

/** A connection that a run cannot read before it is tested, with the test. Nothing for a tested one. */
export function TestProblem({ connection: { id, name }, picker }: { connection: CatalogConnection; picker: TablePicker }) {
  if (!picker.needsTest(id)) return null;
  const test = picker.tests[id];
  const failed = test?.state === 'failed';
  return (
    <SourceProblem
      tone={failed ? 'error.main' : 'text.secondary'}
      action={picker.canTest(id) && { label: failed ? 'Test again' : 'Test it', name, busy: test?.state === 'testing', onClick: () => void picker.test(id) }}
    >
      {test?.state === 'testing' ? 'Testing the connection...' : failed ? `The last test failed${test.message ? `: ${test.message}` : '.'}` : picker.canTest(id) ? 'Not tested. A run needs a tested connection.' : 'Not tested. A run needs a tested connection: ask its owner or an administrator to test it.'}
    </SourceProblem>
  );
}
