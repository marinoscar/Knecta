/**
 * The result of a relationship's check (#624, mocks 05 and 06): four counts
 * and a sentence, worded from the same evidence as the review panel
 * (`review/relationshipEvidence.ts`). Counts only, never a value.
 *
 * A check fails when the join is empty, when fewer than half of the distinct
 * values are found, or when it is no better than chance. Rows without a match
 * on a check that passed are a warning. A count that was not made says so.
 */
import { Box, Typography } from '@mui/material';
import { WarningAmber as WarningIcon } from '@mui/icons-material';
import type { ReactNode } from 'react';
import type { ElementCheck, Fragment } from '../../../services/semanticModelAuthoring';
import { QUERY_DATASET_NOT_SUPPORTED_YET, reasonSentence } from '../review/reasonSentences';
import { crossSourceReason, isCrossSource, sampledMatch, shareText } from '../review/crossSourceProof';
import { percent, proofSentence, relationshipEvidence } from '../review/relationshipEvidence';
import { CheckResultCard } from './EditorParts';
import { relationshipValues } from './relationshipFragment';
import { formatTime, useDisplayTimeZone } from '../../../ui';

export interface RelationshipCheckViewProps {
  /** The draft that was checked. */
  fragment: Fragment;
  check: ElementCheck;
  /** When it ran; null for a result stored earlier. */
  checkedAt: Date | null;
}

type Tone = 'error' | 'warning' | null;

function Tile({ value, share, label, tone = null }: { value: string; share?: string; label: string; tone?: Tone }) {
  const color = tone ? `${tone}.main` : 'text.primary';
  return (
    <Box component="li" data-tone={tone ?? undefined} sx={{ border: 1, borderColor: tone ? `${tone}.main` : 'divider', borderRadius: 1, bgcolor: 'background.default', px: 1.5, py: 1.25, minWidth: 0 }}>
      <Typography component="p" variant="h6" sx={{ color, lineHeight: 1.3, overflowWrap: 'anywhere' }}>
        {value}
        {share && (
          <Typography component="span" variant="body2" sx={{ ml: 0.75, color: 'inherit' }}>
            ({share})
          </Typography>
        )}
      </Typography>
      <Typography component="p" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
        {label}
      </Typography>
    </Box>
  );
}

const n = (v: number) => v.toLocaleString('en-US');
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function RelationshipCheckView({ fragment, check, checkedAt }: RelationshipCheckViewProps) {
  const timeZone = useDisplayTimeZone();
  const v = relationshipValues(fragment);
  const ev = relationshipEvidence(check);
  const c = ev.containment;
  const across = isCrossSource(ev);
  const orphans = ev.orphanRows ?? null;
  const unique = ev.uniqueness;
  const columns = v.pairs.map((p) => p.from).join(', ');
  const target = v.pairs.map((p) => `${v.to}.${p.to}`).join(', ');
  const passed = check.status === 'passed';
  const low = check.reasonCode === 'low_containment';

  const tiles: ReactNode[] = [];
  if (c) {
    tiles.push(<Tile key="distinct" value={n(c.fromDistinct)} label={`Distinct ${columns} in ${v.from}`} />);
    tiles.push(<Tile key="found" value={n(c.matchedDistinct)} share={percent(c.ratio)} label={`Found in ${v.to}`} tone={low ? 'error' : null} />);
  }
  if (across && typeof ev.sampledKeys === 'number') {
    tiles.push(<Tile key="sampled" value={n(ev.sampledKeys)} label={`Sampled keys of ${v.from}`} />);
    if (typeof ev.matchedKeys === 'number')
      tiles.push(<Tile key="found" value={n(ev.matchedKeys)} share={typeof ev.matchRate === 'number' ? shareText(ev.matchRate) : undefined} label={`Found in ${v.to}`} tone={low ? 'error' : null} />);
  }
  if (orphans !== null) tiles.push(<Tile key="orphans" value={n(orphans)} label="Rows without a match" tone={passed && orphans > 0 ? 'warning' : null} />);
  if (unique && (unique.status === 'unique' || unique.status === 'not_unique')) {
    const { keyRows, keyDistinct } = unique;
    const duplicates = typeof keyRows === 'number' && typeof keyDistinct === 'number' ? keyRows - keyDistinct : unique.status === 'unique' ? 0 : null;
    tiles.push(<Tile key="duplicates" value={duplicates === null ? 'Some' : n(duplicates)} label="Duplicates on the “one” side" tone={unique.status === 'not_unique' ? 'warning' : null} />);
  } else if (unique?.status === 'declared' && tiles.length > 0) {
    tiles.push(<Tile key="duplicates" value="Not counted" label="Duplicates on the “one” side: it is a declared key" />);
  }

  const why = (across ? crossSourceReason(check.reasonCode, 'sentence') : null) ?? reasonSentence(check.reasonCode);

  let title: string;
  let text: string;
  if (passed) {
    title = 'Check passed';
    const share = across
      ? `${sampledMatch(ev) ?? 'The sampled keys'} of ${v.from}.${columns} exist in ${v.to}`
      : c && c.ratio < 1 ? `${percent(c.ratio)} of the values of ${v.from}.${columns} exist in ${v.to}` : `Every value of ${v.from}.${columns} exists in ${v.to}`;
    text = `${share}, and ${target} is ${unique?.status === 'declared' ? 'a declared key' : 'unique'}.`;
  } else if (check.status === 'failed') {
    title = low && c ? `Check failed: only ${percent(c.ratio)} of the values of ${v.from}.${columns} exist in ${v.to}` : `Check failed: ${lowerFirst(proofSentence({ checkStatus: 'failed', reasonCode: check.reasonCode, evidence: check.evidence }))}`;
    text = `${low ? `A check fails when fewer than half of the ${across ? 'sampled keys' : 'values'} are found.` : why ?? ''} Only counts are shown. Change the columns and check again, or save it for later.`.trim();
  } else {
    const fromQuery = check.reasonCode === QUERY_DATASET_NOT_SUPPORTED_YET;
    title = fromQuery ? 'Not checked yet' : 'Could not be checked';
    text = fromQuery ? `${reasonSentence(check.reasonCode)} Nothing ran on the warehouse.` : `${why ?? 'The check could not finish.'} The data neither proves nor disproves the join.`;
  }

  return (
    <CheckResultCard
      status={check.status}
      title={title}
      note={checkedAt ? `Checked at ${formatTime(checkedAt, { timeZone })} ${across ? 'on samples of the keys' : 'on the warehouse'}, read-only` : 'From the last stored check'}
    >
      {tiles.length > 0 && (
        <Box component="ul" aria-label="Counts" sx={{ listStyle: 'none', p: 0, m: 0, mb: 1.5, display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: `repeat(${tiles.length}, minmax(0, 1fr))` }, gap: 1.25 }}>
          {tiles}
        </Box>
      )}
      {passed && orphans !== null && orphans > 0 && (
        <Typography variant="body2" sx={{ display: 'flex', gap: 0.75, mb: 0.75, color: 'warning.main' }}>
          <WarningIcon fontSize="small" aria-hidden />
          <span>
            {`${n(orphans)} ${orphans === 1 ? 'row' : 'rows'} without a match${c && c.fromRows > 0 ? ` (${percent(orphans / c.fromRows)} of ${v.from})` : ''}. Accept it if those rows are expected.`}
          </span>
        </Typography>
      )}
      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
        {text}
      </Typography>
    </CheckResultCard>
  );
}
