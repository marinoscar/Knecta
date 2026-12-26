/**
 * What differs between two versions (#1174), for either layer. The versions
 * are chosen from the newest ones; an older one comes in through the address,
 * from "Compare with current" on its page.
 */
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import { Autocomplete, Box, IconButton, TextField, Tooltip, Typography } from '@mui/material';
import { useCallback, useMemo } from 'react';

import { compareHistoryVersions, listHistory, type HistoryComparison, type HistorySubject, type HistoryVersion } from '../../services/changeHistory';
import { CardSkeleton, DateTime, EmptyState, PageHeader } from '../../ui';
import { ElementChanges } from './ElementChanges';
import { HistoryProblem } from './HistoryProblem';
import type { HistoryPaths } from './historyPaths';
import type { ElementPlace, SetElementPlace } from './useElementPlace';
import { useHistoryRead } from './useHistoryRead';
import { SUBJECT_NOUN, actorName, num } from './versionSentence';

export interface CompareViewProps {
  subject: HistorySubject;
  subjectName?: string;
  /** Null: see `HistoryPaths.compare`. */
  from: number | null;
  to: number | null;
  onVersions: (from: number, to: number) => void;
  paths: HistoryPaths;
  place: ElementPlace;
  onPlace: SetElementPlace;
}

/** Versions offered to choose from; the most one page of the list has. */
const OFFERED = 100;

function VersionSelect({ label, value, versions, onChange }: { label: string; value: number | null; versions: readonly HistoryVersion[]; onChange: (version: number) => void }) {
  const known = useMemo(() => new Map(versions.map((v) => [v.version, v])), [versions]);
  const options = useMemo(() => {
    const numbers = [...known.keys()];
    return value !== null && !known.has(value) ? [...numbers, value] : numbers;
  }, [known, value]);
  return (
    <Autocomplete<number, false, true>
      options={options}
      // Null until the versions are read; undefined would make it uncontrolled
      value={value as number}
      disableClearable
      onChange={(_e, next) => onChange(next)}
      getOptionLabel={(v) => `Version ${v}`}
      renderInput={(params) => <TextField {...params} label={label} />}
      renderOption={({ key, ...props }: React.HTMLAttributes<HTMLLIElement> & { key?: React.Key }, v) => {
        const version = known.get(v);
        return (
          <li key={key ?? v} {...props}>
            <Box sx={{ minWidth: 0, py: 0.25 }}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                Version {v}
                {version?.current && ', current'}
              </Typography>
              {version && (
                <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  {actorName(version)} · <DateTime value={version.createdAt} interactive={false} />
                  {version.pin && ` · ${version.pin.name}`}
                </Typography>
              )}
            </Box>
          </li>
        );
      }}
      sx={{ flex: '1 1 220px', maxWidth: { sm: 320 } }}
    />
  );
}

/** "3 elements differ: 1 added, 2 changed." */
function differences({ counts, total }: HistoryComparison): string {
  const of = (key: 'added' | 'changed' | 'removed' | 'affected') => Object.values(counts).reduce((n, c) => n + (c?.[key] ?? 0), 0);
  const parts = [
    [of('added'), 'added'],
    [of('changed'), 'changed'],
    [of('removed'), 'removed'],
    [of('affected'), 'only affected'],
  ] as const;
  const words = parts.filter(([n]) => n > 0).map(([n, word]) => `${num(n)} ${word}`);
  return `${num(total)} ${total === 1 ? 'element differs' : 'elements differ'}${words.length > 0 ? `: ${words.join(', ')}` : ''}.`;
}

export function CompareView({ subject, subjectName, from, to, onVersions, paths, place, onPlace }: CompareViewProps) {
  const { layer, id } = subject;
  const { page } = place;
  const readList = useCallback(() => listHistory({ layer, id }, { pageSize: OFFERED }), [layer, id]);
  const versions = useHistoryRead(`${layer} ${id}`, readList);
  const recorded = versions.data?.items;
  const later = to ?? recorded?.[0]?.version ?? null;
  const earlier = from ?? recorded?.find((v) => v.version !== later)?.version ?? null;

  const ready = earlier !== null && later !== null && earlier !== later;
  const readDiff = useMemo(() => (ready ? () => compareHistoryVersions({ layer, id }, earlier, later, { page }) : null), [ready, layer, id, earlier, later, page]);
  const { data, loading, error, reload } = useHistoryRead(`${layer} ${id} ${earlier} ${later}`, readDiff);

  const change = (nextFrom: number | null, nextTo: number | null) => {
    if (nextFrom !== null && nextTo !== null) onVersions(nextFrom, nextTo);
  };

  const none = recorded && earlier === null;
  return (
    <>
      <PageHeader title="Compare two versions" back={{ to: paths.list, label: 'History' }} subtitle={subjectName} />
      {versions.error !== null && <HistoryProblem error={versions.error} listPath={paths.list} onRetry={versions.reload} />}
      {none ? (
        <EmptyState title="There is only one version" body={`The next change to this ${SUBJECT_NOUN[layer]} gives you two versions to compare.`} />
      ) : (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, mb: 2 }}>
          <VersionSelect label="From version" value={earlier} versions={recorded ?? []} onChange={(v) => change(v, later)} />
          <Tooltip title="Swap the versions">
            <span>
              <IconButton aria-label="Swap the versions" disabled={!ready} onClick={() => change(later, earlier)} sx={{ width: 44, height: 44 }}>
                <SwapHorizIcon />
              </IconButton>
            </span>
          </Tooltip>
          <VersionSelect label="To version" value={later} versions={recorded ?? []} onChange={(v) => change(earlier, v)} />
        </Box>
      )}
      {versions.data && versions.data.total > versions.data.items.length && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          The newest {num(versions.data.items.length)} versions are listed. For an older one, open it in the history and choose Compare with current.
        </Typography>
      )}
      {earlier !== null && earlier === later && <EmptyState title="Choose two different versions" />}
      {error !== null && <HistoryProblem error={error} listPath={paths.list} onRetry={reload} />}
      {!data && loading && <CardSkeleton rows={6} />}
      {data && data.total === 0 && <EmptyState title="Nothing differs" body={`Versions ${data.from} and ${data.to} are the same.`} />}
      {data && data.total > 0 && (
        <>
          <Typography sx={{ mb: 2 }}>{differences(data)}</Typography>
          <ElementChanges
            layer={layer}
            data={data}
            loading={loading}
            place={place}
            onPlace={onPlace}
            title="Different"
            beforeTitle={`version ${data.from}`}
            afterTitle={`version ${data.to}`}
            paths={paths}
          />
        </>
      )}
    </>
  );
}
