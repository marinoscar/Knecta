/**
 * One finding on its own (OD.9): `?section=doctor&finding=<id>`, optionally
 * `&run=<id>` (the latest check-up when absent). What changed in the source,
 * what it affects layer by layer, and the treatment as numbered steps.
 *
 * A finding has a new id in every check-up. When a new one ends while this
 * page is open, the same finding is looked up by its fingerprint: the page
 * then shows it as the new check-up sees it, or says that it is gone.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Link, Typography } from '@mui/material';
import { ArrowBack as BackIcon, SearchOff as MissingIcon, TaskAlt as GoneIcon } from '@mui/icons-material';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../../services/api';
import {
  getDoctorFinding,
  listDoctorFindings,
  type DoctorFinding,
  type DoctorFindingCode,
  type DoctorFindingDetailResponse,
  type DoctorLayer,
  type DoctorRunSummary,
} from '../../../services/ontologyDoctor';
import { CardSkeleton, EmptyState, ErrorBanner, StatusChip } from '../../../ui';
import { DoctorAcknowledgement } from './DoctorAcknowledgement';
import { DoctorConnectionLine } from './DoctorConnectionLine';
import { DoctorFindingMarks } from './DoctorFindingMarks';
import { DoctorAnswersUntilTreated, namesNeededElement } from './DoctorAnswersUntilTreated';
import { DoctorImpact } from './DoctorImpact';
import { DoctorSourceChanges } from './DoctorSourceChanges';
import type { DoctorTreatmentHandlers } from './DoctorTreatmentButton';
import { DoctorTreatmentPlan } from './DoctorTreatmentPlan';
import { impactOf, sourceChanges } from './findingImpact';
import { LAYER_LABEL, domainText, findingText, joinNames } from './findingText';
import { doctorPath, type TreatmentContext } from './treatmentLinks';
import { useFindingConnection } from './useFindingConnection';
import { goneText, retestOf } from './retested';
import { RelativeTime, formatDayMonth, useDisplayTimeZone } from '../../../ui';

export interface DoctorFindingDetailProps extends DoctorTreatmentHandlers {
  ontologyId: string;
  runId: string;
  latest: DoctorRunSummary;
  findingId: string;
  backTo: string;
  /** The finding was acknowledged, or its acknowledgement removed: the verdict and the badge change. */
  onAcknowledgementChanged: () => void;
}

/** The finding last shown, to recognise it in a newer check-up. */
interface Known {
  runId: string;
  fingerprint: string;
  code: DoctorFindingCode;
  layer: DoctorLayer;
}

const LOOKUP_PAGE_SIZE = 100;

/** The id of a finding in another check-up; null when that check-up does not list it, with the inconclusive findings it does list. */
async function findByFingerprint(ontologyId: string, runId: string, fingerprint: string): Promise<{ id: string | null; unread: DoctorFinding[] }> {
  const unread: DoctorFinding[] = [];
  for (let page = 1; ; page += 1) {
    const { items, total } = await listDoctorFindings(ontologyId, runId, { page, pageSize: LOOKUP_PAGE_SIZE });
    const same = items.find((f) => f.fingerprint === fingerprint);
    if (same) return { id: same.id, unread };
    unread.push(...items.filter((f) => f.severity === 'inconclusive'));
    if (items.length === 0 || page * LOOKUP_PAGE_SIZE >= total) return { id: null, unread };
  }
}

function Header({ context, finding, title }: { context: TreatmentContext; finding: DoctorFindingDetailResponse; title: string }) {
  const timeZone = useDisplayTimeZone();
  const connection = useFindingConnection(finding, context);
  const { concepts, domain, subject } = finding;
  const question = subject.kind === 'verified_query' ? finding.resolved.verifiedQueries.find((q) => q.id === subject.key)?.question : undefined;
  const facts = [
    concepts.length === 0 ? 'Whole ontology' : `${concepts.length === 1 ? 'Concept' : 'Concepts'}: ${joinNames(concepts)}`,
    domain ? domainText(domain) : null,
    LAYER_LABEL[finding.layer],
  ].filter(Boolean);
  const sourceSaysIt = sourceChanges(finding) !== null;
  return (
    <Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <StatusChip status={finding.severity} />
        <DoctorFindingMarks finding={finding} />
        <Typography variant="body2" color="text.secondary" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {facts.join(' · ')} · <RelativeTime value={finding.firstSeenAt} prefix="first seen" />
        </Typography>
      </Box>
      <Typography variant="h5" component="h2" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
        {title}
      </Typography>
      <DoctorConnectionLine connection={connection} />
      {question && (
        <Typography sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>“{question}”</Typography>
      )}
      {!sourceSaysIt && (
        <Typography color="text.secondary" sx={{ mt: 0.5, maxWidth: '80ch', overflowWrap: 'anywhere' }}>
          {findingText(finding).sentence}
        </Typography>
      )}
      {finding.carriedFromCheckedAt && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          Found by the{' '}
          <Link component={RouterLink} to={doctorPath(context.ontologyId, { run: finding.carriedFromRunId })}>
            full examination on {formatDayMonth(finding.carriedFromCheckedAt, undefined, { timeZone })}
          </Link>
          .
        </Typography>
      )}
    </Box>
  );
}

function nothingText(f: DoctorFindingDetailResponse): string {
  if (f.severity === 'info') return 'Nothing today.';
  return f.subject.kind === 'ontology' ? 'The whole ontology.' : 'The check-up found nothing else that depends on it.';
}

export function DoctorFindingDetail({ ontologyId, runId, latest, findingId, backTo, onAcknowledgementChanged, ...handlers }: DoctorFindingDetailProps) {
  const [, setParams] = useSearchParams();
  const [finding, setFinding] = useState<DoctorFindingDetailResponse | null>(null);
  /** `gone`: a newer check-up no longer lists the finding that was on screen. */
  const [missing, setMissing] = useState<'unknown' | { gone: Known; unread: DoctorFinding[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stillThere, setStillThere] = useState<string | null>(null);
  const known = useRef<Known | null>(null);
  const request = useRef(0);
  const top = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    const id = ++request.current;
    setFinding(null);
    setMissing(null);
    setError(null);
    try {
      const result = await getDoctorFinding(ontologyId, runId, findingId);
      if (id !== request.current) return;
      known.current = { runId, fingerprint: result.fingerprint, code: result.code, layer: result.layer };
      setFinding(result);
    } catch (err) {
      if (id !== request.current) return;
      // 400: the address holds something that is not an id.
      const absent = err instanceof ApiError && (err.status === 404 || err.status === 400);
      if (!absent) {
        setError(err instanceof Error ? err.message : 'Failed to load the finding');
        return;
      }
      const before = known.current;
      if (!before || before.runId === runId) {
        setMissing('unknown');
        return;
      }
      try {
        const { id: next, unread } = await findByFingerprint(ontologyId, runId, before.fingerprint);
        if (id !== request.current) return;
        if (!next) {
          setMissing({ gone: before, unread });
          return;
        }
        setStillThere(next);
        setParams(
          (cur) => {
            const p = new URLSearchParams(cur);
            p.set('finding', next);
            return p;
          },
          { replace: true },
        );
      } catch (lookupError) {
        if (id === request.current) setError(lookupError instanceof Error ? lookupError.message : 'Failed to load the finding');
      }
    }
  }, [ontologyId, runId, findingId, setParams]);

  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load]);

  // Coming from far down the list, the page starts at its top.
  useEffect(() => {
    const el = top.current;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: 'start' });
  }, []);

  const back = { key: 'back', label: 'Back to the diagnosis', to: backTo };
  const own: DoctorTreatmentHandlers = { ...handlers, context: { ...handlers.context, onFindingPage: true } };
  const title = finding ? findingText(finding).title : '';
  const source = finding && sourceChanges(finding);
  return (
    <Box ref={top} sx={{ display: 'flex', flexDirection: 'column', gap: 2, scrollMarginTop: (theme) => theme.spacing(10) }}>
      {!missing && (
        <Box>
          <Button component={RouterLink} to={backTo} startIcon={<BackIcon />} sx={{ minHeight: 44, ml: -1 }}>
            {back.label}
          </Button>
        </Box>
      )}
      <ErrorBanner error={error} onRetry={() => void load()} />
      {missing && missing !== 'unknown' && (
        <EmptyState
          Icon={GoneIcon}
          title="The latest check-up no longer lists this finding"
          body={goneText(retestOf(latest, missing.gone, missing.unread), missing.gone.code)}
          action={back}
        />
      )}
      {missing === 'unknown' && (
        <EmptyState
          Icon={MissingIcon}
          title={runId === latest.id ? 'This finding is not in the latest check-up' : 'This finding is not in that check-up'}
          body="It may have been treated since, or the check-up was run again."
          action={back}
        />
      )}
      {!finding && !missing && !error && <CardSkeleton rows={3} />}
      {finding && (
        <Box component="article" aria-label={title} data-severity={finding.severity} sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
          <Header context={handlers.context} finding={finding} title={title} />
          {runId !== latest.id && <Alert severity="info">This finding is from an earlier check-up. The latest one may say something else.</Alert>}
          {stillThere === finding.id && <Alert severity="warning">The latest check-up still sees this finding.</Alert>}
          <Box sx={{ display: 'grid', gap: 2.5, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) minmax(320px, 35%)' } }}>
            <Box sx={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2.5 }}>
              {source && <DoctorSourceChanges {...source} />}
              <DoctorImpact
                {...impactOf(finding, handlers.context)}
                nothing={nothingText(finding)}
                // The Data Agent follows the latest check-up only.
                untilTreated={runId === latest.id && namesNeededElement(finding) ? <DoctorAnswersUntilTreated latest={latest} hasPermission={handlers.context.hasPermission} /> : undefined}
              />
            </Box>
            <Box sx={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2.5 }}>
              <DoctorTreatmentPlan finding={finding} {...own} />
              {/* A finding that another one explains does not count, so there is nothing to snooze. */}
              {runId === latest.id && handlers.context.hasPermission('ontologies:write') && (!finding.causedBy || finding.acknowledged) && (
                <DoctorAcknowledgement
                  ontologyId={ontologyId}
                  finding={finding}
                  onNotify={handlers.onNotify}
                  onChanged={(acknowledged) => {
                    setFinding((cur) => (cur?.id === finding.id ? { ...cur, acknowledged } : cur));
                    onAcknowledgementChanged();
                  }}
                />
              )}
            </Box>
          </Box>
        </Box>
      )}
    </Box>
  );
}
