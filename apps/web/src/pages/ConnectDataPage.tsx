/**
 * "Connect concepts to data" (BF.10, #1237): the suggestions for the concepts
 * without data. A person changes what is wrong, confirms concept by concept,
 * and one button connects what is confirmed. Nothing is confirmed beforehand.
 *
 * The open concept is `?concept=`: beside the list from `md` up, a screen of
 * its own below, so that Back leads to the list.
 */
import { useEffect, useRef, useState } from 'react';
import { LinkOutlined as ConnectIcon, TaskAltOutlined as DoneIcon } from '@mui/icons-material';
import { Alert, Box, Button, Typography } from '@mui/material';
import { useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router-dom';

import { ConceptList } from '../components/ontologies/connect/ConceptList';
import { ConceptMatch } from '../components/ontologies/connect/ConceptMatch';
import { countOf } from '../components/ontologies/connect/connectText';
import { isBusinessOnly } from '../components/ontologies/businessOnly';
import { useAuth } from '../contexts/AuthContext';
import { useConnectData } from '../hooks/useConnectData';
import { usePermissions } from '../hooks/usePermissions';
import { getOntology } from '../services/api';
import { APPLY_MAX } from '../services/connectData';
import type { Ontology } from '../types';
import { CardSkeleton, EmptyState, ErrorBanner, PageContainer, PageHeader, useBreakpoint } from '../ui';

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
  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('ontologies:write');
  const [ontology, setOntology] = useState<Ontology | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [params, setParams] = useSearchParams();
  const asked = params.get('concept');

  useEffect(() => {
    let current = true;
    setError(null);
    getOntology(id).then(
      (o) => current && setOntology(o),
      (err: unknown) => current && setError(err instanceof Error && err.message ? err.message : 'The ontology could not be read'),
    );
    return () => {
      current = false;
    };
  }, [id, attempt]);

  const stop = ontology && blocked(ontology);
  const connect = useConnectData(id, userId, canWrite && !!ontology && !stop);
  const { data, views, ready, openNamed } = connect;

  // Opened by its address, and not among the concepts read so far.
  const [missing, setMissing] = useState<string | null>(null);
  const known = asked !== null && views.some((v) => v.concept === asked);
  const loaded = data !== null;
  useEffect(() => {
    if (!loaded || asked === null || known) return undefined;
    let current = true;
    setMissing(null);
    openNamed(asked).then(
      (found) => current && !found && setMissing(asked),
      () => current && setMissing(asked),
    );
    return () => {
      current = false;
    };
  }, [loaded, asked, known, openNamed]);

  const open = (concept: string) => setParams({ concept }, { replace: isDesktop });
  // The first one with something to check, and it stays when it is confirmed.
  const first = (views.find((v) => v.dataset !== null) ?? views[0])?.concept ?? null;
  const selected = known ? asked : isDesktop && asked === null ? first : null;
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

  // Nothing was connected: the button was disabled meanwhile, and the notice says why.
  const noticeRef = useRef<HTMLDivElement>(null);
  const refused = useRef(false);
  const { applying } = connect;
  useEffect(() => {
    if (applying || !refused.current) return;
    refused.current = false;
    noticeRef.current?.focus();
  }, [applying]);

  const nextOf = (concept: string) => {
    const at = views.findIndex((v) => v.concept === concept);
    const rest = [...views.slice(at + 1), ...views.slice(0, at)];
    const next = rest.find((v) => v.state !== 'confirmed' && v.dataset !== null) ?? null;
    return next && { label: next.label, open: () => open(next.concept) };
  };

  const handleApply = async () => {
    refused.current = true;
    const result = await connect.apply();
    if (result) navigate(`/ontologies/${id}`, { state: { connectedData: result } });
  };

  const back = { to: `/ontologies/${id}`, label: ontology?.name ?? 'Ontology' };
  const onePhone = !isDesktop && asked !== null;
  const nothingLeft = data !== null && views.length === 0;
  const sending = Math.min(ready, APPLY_MAX);
  const left = data ? data.total - ready : 0;

  const body = !canWrite ? (
    <Alert severity="info">You need permission to edit ontologies to connect concepts to data.</Alert>
  ) : error ? (
    <ErrorBanner error={error} onRetry={() => setAttempt((n) => n + 1)} />
  ) : stop ? (
    <EmptyState Icon={ConnectIcon} {...stop} action={{ key: 'open', label: 'Open the ontology', to: back.to }} />
  ) : connect.loadError ? (
    <ErrorBanner error={connect.loadError} onRetry={() => void connect.reload()} />
  ) : !data ? (
    <CardSkeleton rows={4} />
  ) : (
    <>
      {connect.notice && (
        <Alert ref={noticeRef} tabIndex={-1} severity={connect.notice.severity} role="alert" onClose={connect.clearNotice} sx={{ mb: 2, outline: 'none', overflowWrap: 'anywhere' }}>
          {connect.notice.text}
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
              ) : missing !== null && missing === asked ? (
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
        subtitle={ontology?.semanticModel ? `From the semantic model ${ontology.semanticModel.name}. Check the suggestions, change what is wrong, then connect.` : undefined}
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
          <Typography variant="body2" color="text.secondary" role="status">
            {ready === 0
              ? 'Nothing is confirmed yet. Confirm each concept that is right.'
              : `${countOf(ready, 'concept')} confirmed, kept in this browser until you connect.${left > 0 ? ` ${countOf(left, 'concept')} would stay without data.` : ''}`}
          </Typography>
        )}
      </PageHeader>
      {body}
    </PageContainer>
  );
}
