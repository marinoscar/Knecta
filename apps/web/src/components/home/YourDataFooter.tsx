import { Box, Divider, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import type { HomeCounts } from '../../types';
import { SectionLoadError } from './HomeSection';

export interface YourDataFooterProps {
  counts: HomeCounts | null;
  failed?: boolean;
  onRetry?: () => void;
  /** Show "Add data" (the user can create a connection). */
  canAddData?: boolean;
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** The foot of home: what the user's data is made of, and a way to add more. */
export function YourDataFooter({ counts, failed = false, onRetry, canAddData = false }: YourDataFooterProps) {
  const links: { label: string; to: string }[] = [];
  // None of these: their place in the navigation is hidden too, for a person who cannot create one
  if (counts?.connections) links.push({ label: plural(counts.connections, 'connection', 'connections'), to: '/connections' });
  if (counts?.semanticModels) {
    links.push({ label: plural(counts.semanticModels, 'semantic model', 'semantic models'), to: '/semantic-models' });
  }
  if (counts?.ontologies != null) links.push({ label: plural(counts.ontologies, 'ontology', 'ontologies'), to: '/ontologies' });
  if (canAddData) links.push({ label: 'Add data', to: '/connections' });

  if (!failed && links.length === 0) return null;

  return (
    <Box component="footer" data-testid="home-your-data">
      <Divider sx={{ mb: 1 }} />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 3, rowGap: 0 }}>
        <Typography variant="body2" color="text.secondary" component="span">
          Your data
        </Typography>
        {failed && <SectionLoadError onRetry={onRetry} />}
        {(failed ? links.filter((l) => l.label === 'Add data') : links).map((l) => (
          <Link
            key={l.label}
            component={RouterLink}
            to={l.to}
            variant="body2"
            underline="hover"
            sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}
          >
            {l.label}
          </Link>
        ))}
      </Box>
    </Box>
  );
}
