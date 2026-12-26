// What the list of versions offers to everyone who can read it (#1174): open a
// version, and compare two.
import CompareArrowsIcon from '@mui/icons-material/CompareArrows';
import { Button } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import type { HistoryPaths } from './historyPaths';

export function ViewVersionLink({ paths, version }: { paths: HistoryPaths; version: number }) {
  return (
    <Button variant="outlined" size="small" component={RouterLink} to={paths.version(version)} aria-label={`View version ${version}`} sx={{ minHeight: { xs: 44, md: 32 }, alignSelf: 'flex-start' }}>
      View
    </Button>
  );
}

export function CompareVersionsLink({ paths }: { paths: HistoryPaths }) {
  return (
    <Button variant="outlined" component={RouterLink} to={paths.compare()} startIcon={<CompareArrowsIcon />} sx={{ minHeight: { xs: 44, md: 36 } }}>
      Compare two versions
    </Button>
  );
}
