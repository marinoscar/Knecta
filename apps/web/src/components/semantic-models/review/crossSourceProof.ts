/**
 * Words for the proof of a relationship between two connections (#646). Such
 * a proof compares samples of the keys in DuckDB (#645), so it has no join
 * probe and no count of rows without a match, and none is shown as "Not run".
 * Pure. Counts and ratios only, never a key.
 */
import type { ModelElement } from '../../../services/semanticModelElements';
import type { ProofStep, RelationshipEvidence } from './relationshipEvidence';

const n = (v: number) => v.toLocaleString('en-US');

/** 0.987 → "98.7%". Only a whole match is "100%", and only no match at all is "0%". */
export function shareText(ratio: number): string {
  const p = ratio * 100;
  if (p > 0 && p < 0.1) return 'less than 0.1%';
  if (p < 100 && p > 99.9) return '99.9%';
  const r = Math.round(p * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}%`;
}

/** Says that columns of the target were left out of the comparison because they repeat its key (#758), in a proof of either kind; null when none was. */
export function copiesLeftOutNote(ev: RelationshipEvidence): string | null {
  const copies = ev.decoys?.copiesLeftOut ?? 0;
  if (copies <= 0) return null;
  return copies === 1 ? '1 other column was left out of the comparison: it repeats the key.' : `${n(copies)} other columns were left out of the comparison: they repeat the key.`;
}

export function isCrossSource(ev: RelationshipEvidence): boolean {
  return ev.kind === 'cross_source';
}

/** "4,935 of 5,000 sampled keys (98.7%)"; null when no keys were compared. */
export function sampledMatch(ev: RelationshipEvidence): string | null {
  const { sampledKeys: sampled, matchedKeys: matched } = ev;
  if (typeof sampled !== 'number' || sampled <= 0) return null;
  const rate = typeof ev.matchRate === 'number' ? ev.matchRate : typeof matched === 'number' ? matched / sampled : null;
  if (rate === null) return null;
  return typeof matched === 'number' ? `${n(matched)} of ${n(sampled)} sampled keys (${shareText(rate)})` : `${shareText(rate)} of ${n(sampled)} sampled keys`;
}

/** Why a check between connections did not pass: short, and as a sentence of the panel. */
const REASONS: Record<string, { short: string; sentence: string }> = {
  dense_integer_keys: {
    short: 'both sides use serial numbers, so a match says little; name the link in the generation context, or decide yourself',
    sentence: 'Both sides use serial numbers, so a match says little. Name the link in the generation context, or decide yourself.',
  },
  sample_too_small: { short: 'too few keys to compare', sentence: 'The sample holds too few keys for a match to say anything.' },
  unsupported_type: { short: 'the key columns have types that cannot be compared', sentence: 'The key columns have types that cannot be compared with each other.' },
  duckdb_failed: { short: 'the samples could not be compared', sentence: 'The keys were read, but DuckDB could not compare them.' },
  unknown_source: { short: 'the connection of a table is not known', sentence: 'Knecta does not know which connection one of the tables is in, so its keys could not be read.' },
  excluded_by_context: { short: 'the generation context says these keys differ', sentence: 'The generation context says these keys do not refer to the same thing.' },
  target_not_unique: { short: 'the target is not unique', sentence: 'The key on the "one" side holds duplicates, so a row could match several.' },
  no_decoy_columns: { short: 'no other column to compare against', sentence: 'The target has no other column to compare the match against, so it could be chance.' },
  no_rows: { short: 'one side has no keys', sentence: 'One of the two sides has no keys to sample.' },
  timeout: { short: 'a connection did not answer in time', sentence: 'One of the connections did not answer in time.' },
  permission_denied: { short: 'Knecta may not read a table', sentence: 'The user of one of the connections may not read its table.' },
  no_warehouse: {
    short: 'the SQL warehouse of a connection is not running; start it, then check again',
    sentence: 'The SQL warehouse of one of the connections is not running or did not answer. Start it, then check again.',
  },
  unity_catalog_required: {
    short: 'a table is not in Unity Catalog, where Knecta reads Databricks tables',
    sentence: 'Knecta reads Databricks tables only from Unity Catalog, and one of the tables is not in it.',
  },
  unsupported_engine: { short: 'keys of this type of connection cannot be sampled', sentence: 'Keys of this type of connection cannot be sampled yet.' },
  query_failed: { short: 'the keys could not be read', sentence: 'The keys of one of the connections could not be read.' },
  column_missing: { short: 'a column it links does not exist', sentence: 'A column it links does not exist.' },
  join_empty: { short: 'no sampled key matches', sentence: 'No sampled key was found on the other side.' },
  low_containment: { short: 'too few sampled keys match', sentence: 'Too few sampled keys were found on the other side.' },
  no_better_than_chance: { short: 'the match is no better than chance', sentence: 'An unrelated column matches about as well, so the match is no better than chance.' },
};

export function crossSourceReason(code: string | null | undefined, form: 'short' | 'sentence'): string | null {
  return code ? REASONS[code]?.[form] ?? null : null;
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The Proof column. Null for an element that was not checked: that reads the same everywhere. */
export function crossSourceSentence(el: Pick<ModelElement, 'checkStatus' | 'reasonCode'>, ev: RelationshipEvidence): string | null {
  const match = sampledMatch(ev);
  const why = crossSourceReason(el.reasonCode, 'short') ?? el.reasonCode?.replace(/_/g, ' ');
  if (el.checkStatus === 'passed') return match ? `${match} match` : 'The sampled keys match';
  if (el.checkStatus === 'inconclusive') return `Not proven: ${why ?? 'the proof could not finish'}`;
  if (el.checkStatus === 'failed') return el.reasonCode === 'low_containment' && match ? `Only ${match} match` : why ? upperFirst(why) : 'The proof failed';
  return null;
}

const COERCIONS: Record<string, string> = {
  text_cast: 'as text',
  trim: 'without spaces around them',
  case: 'ignoring upper and lower case',
  integral_numbers: 'as whole numbers',
  composite_key: 'all columns of the key together',
};

/** The proof list of the panel. A step the proof stopped before is left out; the verdict says why it stopped. */
export function crossSourceSteps(el: Pick<ModelElement, 'summary'>, ev: RelationshipEvidence): ProofStep[] {
  const s = el.summary;
  const from = (s.fromColumns ?? []).map((c) => `${s.from}.${c}`).join(', ') || s.from || '?';
  const to = (s.toColumns ?? []).map((c) => `${s.to}.${c}`).join(', ') || s.to || '?';
  const steps: ProofStep[] = [];

  const match = sampledMatch(ev);
  steps.push({
    id: 'containment',
    label: `Sampled keys of ${from} found in ${to}`,
    outcome: match
      ? { kind: 'value', text: match.replace(' sampled keys', '') }
      : { kind: 'check', status: 'inconclusive', note: 'The proof stopped before any keys were compared.' },
  });

  const compared = (ev.coercions ?? []).map((c) => COERCIONS[c] ?? c.replace(/_/g, ' '));
  if (match && compared.length > 0) steps.push({ id: 'compared', label: 'How the keys were compared', outcome: { kind: 'value', text: upperFirst(compared.join(', ')) } });

  const decoys = ev.decoys;
  const leftOut = decoys?.denseLeftOut ?? 0;
  const denseNote =
    leftOut > 0 ? `${n(leftOut)} other ${leftOut === 1 ? 'column was' : 'columns were'} left out of the comparison: serial numbers match by chance.` : null;
  const leftOutNote = [denseNote, copiesLeftOutNote(ev)].filter(Boolean).join(' ') || null;
  const notes = (...parts: (string | null)[]) => {
    const note = parts.filter(Boolean).join(' ');
    return note ? { note } : {};
  };
  const best = typeof decoys?.bestContainment === 'number' ? shareText(decoys.bestContainment) : null;
  if (decoys?.status === 'passed')
    steps.push({ id: 'decoys', label: 'Better than an unrelated column', outcome: { kind: 'check', status: 'passed', ...notes(best && `The best other column matched ${best}.`, leftOutNote) } });
  else if (decoys?.status === 'failed')
    steps.push({ id: 'decoys', label: 'Better than an unrelated column', outcome: { kind: 'check', status: 'failed', ...notes(best && `An unrelated column matched ${best}.`, leftOutNote) } });
  else if (decoys?.status === 'skipped')
    steps.push({
      id: 'decoys',
      label: 'Better than an unrelated column',
      outcome: {
        kind: 'check',
        status: 'inconclusive',
        ...notes(decoys.reason === 'composite_key' ? 'Skipped: a key of several columns has no column to compare with.' : 'Skipped: the target has no other column to compare with.', leftOutNote),
      },
    });

  const u = ev.uniqueness;
  if (u?.status && u.status !== 'not_run') {
    const counted = typeof u.keyRows === 'number' && typeof u.keyDistinct === 'number' ? `${n(u.keyDistinct)} different keys in ${n(u.keyRows)} rows.` : null;
    steps.push({
      id: 'unique',
      label: `${to} is unique`,
      outcome: { kind: 'check', status: u.status === 'not_unique' ? 'failed' : 'passed', ...notes(u.status === 'declared' ? 'A declared key of the table.' : counted) },
    });
  }

  const dense = ev.denseIntegers?.status;
  if (dense === 'dense') steps.push({ id: 'dense', label: 'Keys are more than serial numbers', outcome: { kind: 'check', status: 'inconclusive' } });
  else if (dense === 'not_dense') steps.push({ id: 'dense', label: 'Keys are more than serial numbers', outcome: { kind: 'check', status: 'passed' } });

  if (typeof ev.zeroPaddingMatchRate === 'number')
    steps.push({ id: 'zeros', label: 'Match if leading zeros were ignored (a hint only: the join does not ignore them)', outcome: { kind: 'value', text: shareText(ev.zeroPaddingMatchRate) } });
  return steps;
}

/** The sentence that explains the verdict. Null for an element that was not checked. */
export function crossSourceVerdict(el: Pick<ModelElement, 'checkStatus' | 'reasonCode' | 'summary' | 'inModel'>, ev: RelationshipEvidence): string | null {
  if (el.checkStatus === 'not_checked') return null;
  const match = sampledMatch(ev);
  if (el.checkStatus === 'passed') {
    const head = 'The two tables are in different connections, so no database declares this link.';
    return `${head} ${match ? `The samples support it: ${match} of ${el.summary.from ?? 'one side'} are found in ${el.summary.to ?? 'the other'}.` : 'The samples support it.'}`;
  }
  const why = crossSourceReason(el.reasonCode, 'sentence') ?? (el.checkStatus === 'failed' ? 'The proof failed.' : 'The proof could not finish.');
  if (el.checkStatus === 'inconclusive') return `${why} The samples neither prove nor disprove the link; check it before you accept it.`;
  return el.inModel
    ? `${why} It cannot be accepted. Change its columns and check it again, or reject it.`
    : `${why} It was kept out of the model. To use it, reopen it, change its columns and check it again.`;
}
