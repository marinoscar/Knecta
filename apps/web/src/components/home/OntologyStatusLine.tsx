import { Box, Link } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import type { HomeOntology } from '../../types';
import { RelativeTime } from '../../ui';
import { StatusDot } from './HomeSection';

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** One line under the composer: is the selected ontology ready, and what it holds. */
export function OntologyStatusLine({ ontology }: { ontology: HomeOntology }) {
  const parts: string[] = [];
  if (ontology.conceptCount !== null) parts.push(plural(ontology.conceptCount, 'business concept', 'business concepts'));
  parts.push(plural(ontology.datasetCount, 'dataset', 'datasets'));
  if (ontology.verifiedAnswerCount > 0) {
    parts.push(plural(ontology.verifiedAnswerCount, 'verified answer', 'verified answers'));
  }

  return (
    <Box
      data-testid="home-ontology-status"
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: 2.5,
        rowGap: 0.5,
        typography: 'body2',
        color: 'text.secondary',
        px: 0.5,
      }}
    >
      <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}>
        <StatusDot color={ontology.outOfDate ? 'warning.main' : 'success.main'} />
        {ontology.outOfDate ? `${ontology.name} may be out of date` : `${ontology.name} is ready`}
      </Box>
      {parts.map((p) => (
        <span key={p}>{p}</span>
      ))}
      {ontology.valuesRefreshedAt && (
        <span>
          <RelativeTime value={ontology.valuesRefreshedAt} prefix="Values refreshed" />
        </span>
      )}
      <Link
        component={RouterLink}
        to={`/ontologies/${ontology.id}`}
        underline="hover"
        sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}
      >
        Explore what's in {ontology.name}
      </Link>
    </Box>
  );
}
