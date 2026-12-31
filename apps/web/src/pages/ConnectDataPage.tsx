/**
 * "Connect concepts to data" (BF.10, #1237): the suggestions for the concepts
 * without data. A person changes what is wrong, confirms concept by concept,
 * and one button connects what is confirmed. Nothing is confirmed beforehand.
 *
 * The open concept is `?concept=`: beside the list from `md` up, a screen of
 * its own below, so that Back leads to the list.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { LinkOutlined as ConnectIcon, TaskAltOutlined as DoneIcon } from '@mui/icons-material';
import { Alert, Box, Button, Typography } from '@mui/material';
import { useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router-dom';

import { useItemAccess } from '../components/access/useItemAccess';
import { ConceptList } from '../components/ontologies/connect/ConceptList';
import { ConceptMatch } from '../components/ontologies/connect/ConceptMatch';
import { NO_TABLE, changedModelText, countOf, leftOutText } from '../components/ontologies/connect/connectText';
import { OntologyBuildCard } from '../components/ontologies/build/OntologyBuildCard';
import { OutOfDateOntologyNotice } from '../components/ontologies/build/OutOfDateOntologyNotice';
import { BUILD_CONNECTION_LOST, buildStartError, stoppedAtBudget } from '../components/ontologies/build/buildText';
import { BudgetRetryButton } from '../components/ai-usage/BudgetRetryButton';
import { isBusinessOnly } from '../components/ontologies/businessOnly';
import { useAuth } from '../contexts/AuthContext';
import { useConnectData } from '../hooks/useConnectData';
import { usePolling } from '../hooks/usePolling';
import { getOntology, retryOntologyBuild } from '../services/api';
import { APPLY_MAX } from '../services/connectData';
import type { Ontology } from '../types';
import { ItemNotFound } from '../components/access/ItemNotFound';
import { hasErrorStatus } from '../services/errorCodes';
import { CardSkeleton, ConnectionNotice, EmptyState, ErrorBanner, PageContainer, PageHeader, useBreakpoint } from '../ui';

const TITLE = 'Connect concepts to data';

/** Why nothing can be matched now; null when it can. */
function blocked(ontology: Ontology): { title: string; body: string } | null {
  if (isBusinessOnly(ontology)) return { title: 'No data is connected yet', body: 'Choose a semantic model first: open the ontology, then Connect data.' };
  if (ontology.status === 'creating') return { title: 'The ontology is being built', body: 'The suggestions are ready when the build ends. The ontology page shows how far it is.' };
  if (ontology.status === 'failed') return { title: 'The build did not finish', body: 'The semantic model stays connected. Try the build again on the ontology page, then come back.' };
  if (ontology.status === 'deleting') return { title: 'This ontology is being deleted', body: 'Its concepts cannot be changed any more.' };
  return null;
}

export default function ConnectDataPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { user } = useAuth();
  // Another ontology or person starts over, with choices of its own.
  return <ConnectDataScreen key={`${id}:${user?.id ?? ''}`} id={id} userId={user?.id ?? ''} />;
}

function ConnectDataScreen({ id, userId }: { id: string; userId: string }) {
  const navigate = useNavigate();
  const { isDesktop } = useBreakpoint();
  const [ontology, setOntology] = useState<Ontology | null>(null);
  const canWrite = useItemAccess('ontology', ontology).canEdit;
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [params, setParams] = useSearchParams();
  const asked = params.get('concept');

  useEffect(() => {
    let current = true;
    setError(null);
    setNotFound(false);
    getOntology(id).then(
      (o) => current && setOntology(o),
      (err: unknown) => {
        if (!current) return;
        setNotFound(hasErrorStatus(err, 404));
        setError(err instanceof Error && err.message ? err.message : 'The ontology could not be read');
      },
    );
    return () => {
      current = false;
    };
  }, [id, attempt]);

  const stop = ontology && blocked(ontology);
  const connect = useConnectData(id, userId, canWrite && !!ontology && !stop);
  const { data, views, ready, openNamed } = connect;

  // A build of the graph, seen here: a rebuild started here or elsewhere. It is followed, and what
  // it left is read again once it ends (`active` above). One that failed can be tried again here.
  const building = ontology?.status === 'creating';
  const build = ontology && (building || ontology.status === 'failed') && !isBusinessOnly(ontology) ? ontology.build : null;
  const { failing, lastSuccessAt } = usePolling(async () => setOntology(await getOntology(id)), { active: canWrite && !!building });
  const buildRef = useRef<HTMLDivElement>(null);
  const [started, setStarted] = useState(0);
  useEffect(() => {
    if (started > 0) buildRef.current?.focus();
  }, [started]);
  const follow = (next: Ontology) => {
    connect.reset();
    setOntology(next);
    setStarted((n) => n + 1);
  };
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const retry = async () => {
    setRetrying(true);
    setRetryError(null);
    try {
      follow(await retryOntologyBuild(id));
    } catch (err) {
      setRetryError(buildStartError(err).message);
    } finally {
      setRetrying(false);
    }
  };

  // Opened by its address, and not among the concepts read so far. `error` null: it is not one of them.
  const [missing, setMissing] = useState<{ concept: string; error: string | null } | null>(null);
  const [askedAgain, setAskedAgain] = useState(0);
  const known = asked !== null && views.some((v) => v.concept === asked);
  const loaded = data !== null;
  useEffect(() => {
    if (!loaded || asked === null || known) return undefined;
    let current = true;
    setMissing(null);
    openNamed(asked).then(
      (found) => current && !found && setMissing({ concept: asked, error: null }),
      (err: Error) => current && setMissing({ concept: asked, error: err.message }),
    );
    return () => {
      current = false;
    };
  }, [loaded, asked, known, openNamed, askedAgain]);

  const open = (concept: string) => setParams({ concept }, { replace: isDesktop });
  // The first one with something to check. It stays the one that is open, also when it is left without a table.
  const [start, setStart] = useState<string | null>(null);
  if (views.length > 0 && !views.some((v) => v.concept === start)) setStart((views.find((v) => v.dataset !== null) ?? views[0]).concept);
  const selected = known ? asked : isDesktop && asked === null ? start : null;
  const view = views.find((v) => v.concept === selected) ?? null;

  // Another concept: its heading takes the focus, at the top of the screen.
  const matchRef = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (shown.current !== null && selected !== null && shown.current !== selected) {
      if (!isDesktop) window.scrollTo?.({ top: 0 });
      matchRef.current?.querySelector<HTMLElement>('[data-testid="match-heading"]')?.focus({ preventScroll: isDesktop });
    }
    shown.current = selected ?? (isDesktop ? shown.current : '');
  }, [selected, isDesktop]);

  // Opened from another page, whose button or build card had the focus. A load by address keeps the browser's own.
  const titleRef = useRef<HTMLSpanElement>(null);
  const opened = useRef(useNavigationType() === 'PUSH');
  useEffect(() => {
    if (opened.current) titleRef.current?.focus();
  }, []);

  // Nothing was connected: the button was disabled meanwhile, and the notice says why. It is read as it takes the focus.
  const noticeRef = useRef<HTMLDivElement>(null);
  const noticeId = useId();
  const { notice } = connect;
  useEffect(() => {
    if (notice?.refused) noticeRef.current?.focus();
  }, [notice]);

  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const nextOf = (concept: string) => {
    const at = views.findIndex((v) => v.concept === concept);
    const rest = [...views.slice(at + 1), ...views.slice(0, at)];
    const next = rest.find((v) => v.state !== 'confirmed' && v.dataset !== null) ?? null;
    return next && { label: next.label, open: () => open(next.concept) };
  };

  const handleApply = async () => {
    const result = await connect.apply();
    // Someone who left meanwhile stays where they went.
    if (result && here.current) navigate(`/ontologies/${id}`, { state: { connectedData: result } });
  };

  if (notFound) return <ItemNotFound list="ontologies" />;

  const back = { to: `/ontologies/${id}`, label: ontology?.name ?? 'Ontology' };
  const onePhone = !isDesktop && asked !== null;
  const nothingLeft = data !== null && views.length === 0;
  const sending = Math.min(ready, APPLY_MAX);
  const left = data ? data.total - ready : 0;
  const leftOut = leftOutText(views);

  const body = ontology && !canWrite ? (
    <Alert severity="info">You need permission to edit this ontology to connect concepts to data.</Alert>
  ) : error ? (
    <ErrorBanner error={error} onRetry={() => setAttempt((n) => n + 1)} />
  ) : build ? (
    <Box ref={buildRef} tabIndex={-1} sx={{ '&:focus': { outline: 'none' } }}>
      {retryError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {NO_TABLE.rebuildFailed}. {retryError}
        </Alert>
      )}
      <OntologyBuildCard
        build={build}
        opensWhenDone={building}
        lastUpdateAt={lastSuccessAt}
        notice={failing ? <ConnectionNotice>{BUILD_CONNECTION_LOST}</ConnectionNotice> : null}
        actions={
          ontology?.status === 'failed' ? (
            <BudgetRetryButton budgetStop={stoppedAtBudget(build)} disabled={retrying} onClick={() => void retry()}>
              Try again
            </BudgetRetryButton>
          ) : undefined
        }
      />
    </Box>
  ) : stop ? (
    <EmptyState Icon={ConnectIcon} {...stop} action={{ key: 'open', label: 'Open the ontology', to: back.to }} />
  ) : connect.loadError ? (
    <ErrorBanner error={connect.loadError} onRetry={() => void connect.reload()} />
  ) : !data ? (
    <CardSkeleton rows={4} />
  ) : (
    <>
      {data.link.graph === 'out_of_date' && !nothingLeft && ontology && (
        <Box sx={{ mb: 2 }}>
          <OutOfDateOntologyNotice
            ontology={{ id, name: ontology.name, builtFromVersion: ontology.sourceModelVersion ?? null }}
            waitingFor="the new tables"
            canWrite={canWrite}
            text={{ title: NO_TABLE.changedTitle, body: changedModelText(data.link.notInGraph) }}
            onStarted={follow}
          />
        </Box>
      )}
      {notice && (
        <Alert
          ref={noticeRef}
          tabIndex={-1}
          severity={notice.severity}
          role={notice.refused ? 'group' : 'alert'}
          aria-labelledby={notice.refused ? noticeId : undefined}
          onClose={connect.clearNotice}
          sx={{ mb: 2, outline: 'none', overflowWrap: 'anywhere' }}
        >
          <span id={noticeId}>{notice.text}</span>
        </Alert>
      )}
      {nothingLeft ? (
        <EmptyState Icon={DoneIcon} title="Every concept has data" body="A concept that you add later can be connected here." action={{ key: 'open', label: 'Open the ontology', to: back.to }} />
      ) : (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '300px minmax(0, 1fr)' }, gap: 2, alignItems: 'start' }}>
          {!onePhone && (
            <ConceptList
              views={views}
              total={Math.max(data.total, views.length)}
              selected={selected}
              onOpen={open}
              onMore={data.page < data.totalPages ? () => void connect.loadMore() : undefined}
              loadingMore={connect.loadingMore}
              phone={!isDesktop}
            />
          )}
          {(isDesktop || onePhone) && (
            <Box ref={matchRef} sx={{ minWidth: 0 }}>
              {view ? (
                <ConceptMatch key={view.concept} view={view} connect={connect} next={nextOf(view.concept)} />
              ) : missing?.concept === asked && missing?.error ? (
                <ErrorBanner error={missing.error} onRetry={() => setAskedAgain((n) => n + 1)} />
              ) : missing !== null && missing.concept === asked ? (
                <Alert severity="info">
                  This concept has data already, or is no longer in the ontology.{' '}
                  {!isDesktop && <Button size="small" onClick={() => setParams({})}>See the concepts</Button>}
                </Alert>
              ) : (
                <CardSkeleton rows={3} />
              )}
            </Box>
          )}
        </Box>
      )}
    </>
  );

  if (onePhone && data && !nothingLeft && !stop) {
    return (
      <PageContainer width="wide">
        <Button onClick={() => setParams({})} sx={{ minHeight: 44, px: 0, mb: 1 }}>
          ← {countOf(Math.max(data.total, views.length), 'concept')}
        </Button>
        {body}
      </PageContainer>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        back={back}
        title={
          <Box component="span" ref={titleRef} tabIndex={-1} sx={{ outline: 'none' }}>
            {TITLE}
          </Box>
        }
        subtitle={ontology?.semanticModel?.name ? `From the semantic model ${ontology.semanticModel.name}. Check the suggestions, change what is wrong, then connect.` : undefined}
        primary={{
          key: 'connect',
          label: connect.applying ? 'Connecting...' : sending === 0 ? 'Connect concepts' : `Connect ${countOf(sending, 'concept')}`,
          Icon: ConnectIcon,
          disabled: sending === 0 || connect.applying,
          hidden: !data || nothingLeft || !canWrite,
          onClick: () => void handleApply(),
        }}
      >
        {data && !nothingLeft && (
          <Typography variant="body2" color="text.secondary" component="div" role="status">
            {ready === 0
              ? 'Nothing is confirmed yet. Confirm each concept that is right.'
              : `${countOf(ready, 'concept')} confirmed, kept in this browser until you connect.${left > 0 ? ` ${countOf(left, 'concept')} would stay without data.` : ''}`}
            {leftOut && <Box sx={{ mt: 0.5 }}>{leftOut}</Box>}
          </Typography>
        )}
      </PageHeader>
      {body}
    </PageContainer>
  );
}
