/** The progress, stopped, failed and finished cards of a package import (mocks 21 to 24). */
import { Box, Button, Link, Typography } from '@mui/material';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import type { OntologyPackage } from '../../../services/ontologyPackages';
import { storeOntologyId } from '../../../pages/HomePage';
import { usePermissions } from '../../../hooks/usePermissions';
import { CATCHES_UP, ConnectionNotice, ErrorBanner, StepProgressCard } from '../../../ui';
import { DoneCard } from '../../excel/DoneCard';
import { currentStepTitle, elapsedText, plural, stepOf } from '../../excel/excelText';
import { packageCodeText, packageSteps, PACKAGE_STEPS } from './packageText';

const LABEL = 'Package import';

const RUNNING = {
  read: { title: () => 'Reading the package', progress: 'Progress of the reading', steps: 'Steps of the reading', stop: 'Stop' },
  check: { title: () => 'Checking the package on your connections', progress: 'Progress of the check', steps: 'Steps of the check', stop: 'Stop' },
  import: { title: (name: string) => `Importing ${name}`, progress: 'Progress of the import', steps: 'Steps of the import', stop: 'Stop after this step' },
} as const;

const nameOf = (pkg: OntologyPackage) => pkg.choices?.ontologyName ?? pkg.manifest?.ontology.name ?? pkg.fileName;

export interface RunningProps {
  pkg: OntologyPackage;
  connectionNames: string[];
  failing: boolean;
  lastSuccessAt: number | null;
  busy: boolean;
  error: string | null;
  onStop: () => void;
}

export function PackageRunning({ pkg, connectionNames, failing, lastSuccessAt, busy, error, onStop }: RunningProps) {
  const { phase, progress } = pkg;
  const words = RUNNING[phase];
  const stopping = !progress.canCancel;
  return (
    <StepProgressCard
      label={LABEL}
      notice={failing ? <ConnectionNotice>{`This does not stop the ${phase === 'read' ? 'reading' : phase}. ${CATCHES_UP}`}</ConnectionNotice> : undefined}
      lastUpdateAt={lastSuccessAt}
      title={words.title(nameOf(pkg))}
      status={stopping ? 'Stopping' : stepOf(progress)}
      statusDetail={currentStepTitle(progress, PACKAGE_STEPS)}
      statusExtra={` · ${elapsedText(progress)}`}
      percent={progress.percent}
      percentLabel={words.progress}
      steps={packageSteps(pkg, connectionNames)}
      stepsLabel={words.steps}
      footer={
        phase === 'import' ? (
          <>
            You can leave this page
            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
              {' '}
              or close the browser
            </Box>
            . If you stop, what was created stays
            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
              {' '}
              and you can continue later
            </Box>
            .
          </>
        ) : phase === 'check' ? (
          'You can leave this page. The check goes on and waits here for you. Nothing is created yet.'
        ) : (
          'You can leave this page. Nothing is created yet.'
        )
      }
      actions={
        <Button variant="outlined" color="inherit" onClick={onStop} disabled={busy || stopping} sx={{ minHeight: 44 }}>
          {words.stop}
        </Button>
      }
    >
      <ErrorBanner error={error} />
    </StepProgressCard>
  );
}

export function PackageStopped({ pkg, busy, error, onContinue }: { pkg: OntologyPackage; busy: boolean; error: string | null; onContinue: () => void }) {
  const { progress } = pkg;
  const name = nameOf(pkg);
  const why = pkg.errorCode ? packageCodeText(pkg.errorCode) : 'You stopped it.';
  return (
    <StepProgressCard
      label={LABEL}
      title={`${name} is not finished`}
      status={`Stopped at ${stepOf(progress).toLowerCase()}. What was created is kept.`}
      tone="warning"
      percentLabel="Progress of the import"
      steps={packageSteps(pkg, [])}
      stepsLabel="Steps of the import"
      footer={
        pkg.canContinue
          ? `Continue goes on from step ${Math.max(1, progress.stepIndex)}. Nothing is created twice. The package is kept here for 24 hours.`
          : 'This import cannot be continued. What was created is kept.'
      }
      actions={
        <Box sx={{ display: 'flex', flexDirection: { xs: 'column-reverse', sm: 'row' }, alignSelf: 'stretch', width: { xs: '100%', sm: 'auto' }, gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
          {pkg.ontologyId && (
            <Button variant="outlined" component={RouterLink} to={`/ontologies/${pkg.ontologyId}`}>
              {`Open ${name}`}
            </Button>
          )}
          {pkg.canContinue && (
            <Button variant="contained" onClick={onContinue} disabled={busy}>
              Continue
            </Button>
          )}
        </Box>
      }
    >
      {/* A failed step already says why */}
      {!progress.steps.some((s) => s.state === 'failed') && (
        <Typography variant="body2" sx={{ mt: 1 }}>
          {why}
        </Typography>
      )}
      <ErrorBanner error={error} />
    </StepProgressCard>
  );
}

const finishedIn = ({ progress }: OntologyPackage): string | null => {
  const end = progress.finishedAt ? new Date(progress.finishedAt).getTime() : NaN;
  const text = elapsedText(progress, end);
  return Number.isFinite(end) && text ? `Finished in ${text.replace('running for ', '')}` : null;
};

export function PackageDone({ pkg, connections }: { pkg: OntologyPackage; connections: string[] }) {
  const navigate = useNavigate();
  const { hasPermission } = usePermissions();
  const name = nameOf(pkg);
  const model = pkg.manifest?.semanticModel;
  const concepts = plural(pkg.manifest?.ontology.concepts ?? 0, 'concept');
  const left = pkg.linksLeftOut.length;
  const ask = () => {
    storeOntologyId(pkg.ontologyId!);
    navigate('/');
  };
  const rows: [string, React.ReactNode][] = [];
  if (model && pkg.semanticModelId) {
    rows.push([
      'Semantic model',
      <>
        <Link component={RouterLink} to={`/semantic-models/${pkg.semanticModelId}`} sx={{ display: 'inline-flex', minHeight: 44, alignItems: 'center' }}>
          {pkg.choices?.modelName ?? model.name}
        </Link>
        {` · ${plural(model.tables, 'table')}`}
      </>,
    ]);
  }
  if (connections.length > 0) rows.push(['Connections', connections.join(', ')]);
  rows.push(['Who can use it', 'Only you. Share it when you are ready.']);

  return (
    <DoneCard
      label={LABEL}
      title={`${name} is ready`}
      line={model ? (left === 0 ? `${concepts}, with their data links` : `${concepts}. ${plural(left, 'data link was', 'data links were')} left out.`) : `${concepts}, with no data yet`}
      second={finishedIn(pkg)}
      actions={
        <>
          {pkg.ontologyId && (
            <Button variant="outlined" component={RouterLink} to={`/ontologies/${pkg.ontologyId}`}>
              {`Open ${name}`}
            </Button>
          )}
          {pkg.ontologyId && hasPermission('data_agent:write') && (
            <Button variant="contained" onClick={ask}>
              Ask a question
            </Button>
          )}
        </>
      }
    >
      <Box component="dl" sx={{ m: 0, mt: 2 }}>
        {rows.map(([label, value]) => (
          <Box key={label} sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '180px minmax(0, 1fr)' }, columnGap: 2, py: 0.5, alignItems: 'center', borderTop: 1, borderColor: 'divider', minHeight: 44 }}>
            <Typography component="dt" color="text.secondary">
              {label}
            </Typography>
            <Box component="dd" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere' }}>
              {value}
            </Box>
          </Box>
        ))}
      </Box>
    </DoneCard>
  );
}
