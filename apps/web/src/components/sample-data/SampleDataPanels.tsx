import { Alert, Box, Button, Link, Paper, Stack, Typography } from '@mui/material';
import { type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { usePermissions } from '../../hooks/usePermissions';
import type { SampleDataView } from '../../types/sampleData';
import { StatusChip } from '../../ui';
import { formatDownloadSize } from '../benchmarks/format';

const TARGET = { minHeight: 44 } as const;

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" aria-label={title} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'auto 1fr' }, columnGap: 3, alignItems: 'center' }}>
      {rows.map(([term, value]) => (
        <Box key={term} sx={{ display: 'contents' }}>
          <Typography component="dt" variant="body2" color="text.secondary" sx={{ pt: { xs: 1, sm: 0 } }}>
            {term}
          </Typography>
          <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, minHeight: { xs: 0, sm: 36 }, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, overflowWrap: 'anywhere' }}>
            {value}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

/** What the sample is, what an install creates and costs, and where it comes from. `children`: the install button. */
export function SampleDataAbout({ view, children }: { view: SampleDataView; children?: ReactNode }) {
  const { sample } = view;
  return (
    <Panel title={sample.title}>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        {sample.description}
      </Typography>
      <Typography variant="body2">It gives you:</Typography>
      <Box component="ul" sx={{ mt: 0.5, mb: 2, pl: 3 }}>
        {[
          `A database of its own on the Knecta PostgreSQL server, with ${sample.tables} tables.`,
          'A connection that can only read it.',
          `A semantic model with ${sample.datasets} datasets.`,
          `An ontology you can ask, with ${sample.questions} verified questions.`,
        ].map((text) => (
          <Typography key={text} component="li" variant="body2" sx={{ mb: 0.5 }}>
            {text}
          </Typography>
        ))}
      </Box>
      <Facts
        rows={[
          ['Database', view.databaseName],
          ['Download', `About ${formatDownloadSize(sample.downloadBytes)} from GitHub (${sample.downloadHost})`],
          ['OpenAI key', 'Building the ontology uses a small amount of it, for embeddings. No chat model is called.'],
          [
            'Source',
            <Link key="source" href={sample.sourceUrl} target="_blank" rel="noopener noreferrer" sx={{ display: 'inline-flex', alignItems: 'center', ...TARGET }}>
              {sample.sourceUrl.replace(/^https:\/\//, '').split('/').slice(0, 3).join('/')}
            </Link>,
          ],
          ['Licence', sample.licence],
        ]}
      />
      {children}
    </Panel>
  );
}

export interface SampleDataInstalledProps {
  view: SampleDataView;
  canInstall: boolean;
  starting: boolean;
  onFinish: () => void;
  /** Makes the sample the ontology that home asks. */
  onAsk: (ontologyId: string) => void;
  /** Left out when this person may not. */
  onRemove?: () => void;
}

/** Installed: its parts, what is left to do, and the way to the first question. */
export function SampleDataInstalled({ view, canInstall, starting, onFinish, onAsk, onRemove }: SampleDataInstalledProps) {
  const { hasPermission } = usePermissions();
  const { connection, semanticModel, ontology } = view;

  const part = (item: { name: string } | null, to: string, permission: string): ReactNode => {
    if (!item) return 'Not there';
    if (!hasPermission(permission)) return item.name;
    return (
      <Link component={RouterLink} to={to} sx={{ display: 'inline-flex', alignItems: 'center', ...TARGET }}>
        {item.name}
      </Link>
    );
  };

  // Without a key only the data, the connection and the model can be finished.
  const canFinish = view.embeddingsAvailable || !connection || !semanticModel;
  const canAsk = ontology?.status === 'ready' && hasPermission('data_agent:write');

  return (
    <Panel title="Installed">
      {!view.complete && (
        <Alert severity="info" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
          {view.embeddingsAvailable
            ? `The sample is not complete: ${ontology?.status === 'ready' ? `${view.questionsAdded} of ${view.sample.questions} verified questions are there` : 'its ontology is not ready'}.`
            : 'The ontology and the verified questions need an OpenAI key, and none is set up. Set OPENAI_API_KEY for the Knecta API, restart it, then finish installing here. The connection and the semantic model work without it.'}
        </Alert>
      )}
      <Facts
        rows={[
          ['Connection', part(connection, `/connections?connection=${connection?.id}`, 'connections:read')],
          ['Semantic model', part(semanticModel, `/semantic-models/${semanticModel?.id}`, 'semantic_models:read')],
          [
            'Ontology',
            <>
              {part(ontology, `/ontologies/${ontology?.id}`, 'ontologies:read')}
              {ontology && ontology.status !== 'ready' && <StatusChip status={ontology.status} />}
            </>,
          ],
          ['Verified questions', `${view.questionsAdded} of ${view.sample.questions}`],
        ]}
      />
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{ mt: 2, flexWrap: 'wrap', '& .MuiButton-root': TARGET }}>
        {canAsk && (
          <Button variant="contained" component={RouterLink} to="/" onClick={() => onAsk(ontology.id)}>
            Ask a question
          </Button>
        )}
        {!view.complete && canInstall && (
          <Button variant={canAsk ? 'outlined' : 'contained'} onClick={onFinish} disabled={starting || !canFinish}>
            {starting ? 'Starting…' : 'Finish installing'}
          </Button>
        )}
        {onRemove && (
          <Button variant="outlined" color="error" onClick={onRemove} disabled={starting}>
            Remove
          </Button>
        )}
      </Stack>
    </Panel>
  );
}
