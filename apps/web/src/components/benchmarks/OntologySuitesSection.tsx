// Ontologies as benchmark suites on the Benchmarks page (BM.20, #257;
// docs/specs/BENCHMARKS.md §4): each ready ontology with its active verified
// query count. From `minVerifiedQueries` up it is an available suite; below,
// the card says how to add more. Counts only: never a question or SQL.
import { Box, Link, Paper, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import type { BenchmarkOntologySuite } from '../../types/benchmarks';
import { StatusChip } from '../../ui';

function chip(suite: BenchmarkOntologySuite): { status: string; label: string } {
  switch (suite.state) {
    case 'available':
      return { status: 'ready', label: 'Available' };
    case 'ontology_out_of_date':
      return { status: 'partial', label: 'Ontology out of date' };
    case 'too_few_verified_queries':
    default:
      return { status: 'draft', label: 'Needs more verified queries' };
  }
}

/** "1 verified query", "4 verified queries". */
function verifiedQueries(n: number, adjective = ''): string {
  return `${n} ${adjective}verified ${n === 1 ? 'query' : 'queries'}`;
}

/** What the card says under the count. */
function guidance(suite: BenchmarkOntologySuite): string {
  if (suite.state === 'too_few_verified_queries') {
    const missing = suite.minVerifiedQueries - suite.verifiedQueries;
    return `Add ${verifiedQueries(missing, 'more active ')} to benchmark it (at least ${suite.minVerifiedQueries}). On the ontology's page, open Verified queries and add a question with the SQL that answers it, or mark a correct chat answer as verified.`;
  }
  if (suite.state === 'ontology_out_of_date') {
    return 'The semantic model changed after the last build: rebuild the ontology before benchmarking it.';
  }
  return 'Each verified query is asked as a question; it is left out of the examples of its own trial, and its SQL is the reference answer on your warehouse.';
}

export interface OntologySuitesSectionProps {
  suites: readonly BenchmarkOntologySuite[];
}

export function OntologySuitesSection({ suites }: OntologySuitesSectionProps) {
  if (suites.length === 0) return null;
  return (
    <Box sx={{ mt: 3 }}>
      <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
        Your ontologies
      </Typography>
      <Box
        component="ul"
        aria-label="Ontology suites"
        sx={{ m: 0, p: 0, display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' } }}
      >
        {suites.map((suite) => {
          const c = chip(suite);
          return (
            <Paper
              key={suite.key}
              variant="outlined"
              component="li"
              aria-label={suite.title}
              sx={{ p: 2, minWidth: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1 }}
            >
              <Typography variant="subtitle1" component="h4" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                <Link component={RouterLink} to={`/ontologies/${encodeURIComponent(suite.ontologyId)}`} underline="hover">
                  {suite.title}
                </Link>
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Your ontology · {verifiedQueries(suite.verifiedQueries)}
                {suite.dataAgentEnabled ? '' : ' · off in the Data Agent'}
              </Typography>
              <Box>
                <StatusChip status={c.status} label={c.label} />
              </Box>
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {guidance(suite)}
              </Typography>
            </Paper>
          );
        })}
      </Box>
    </Box>
  );
}
