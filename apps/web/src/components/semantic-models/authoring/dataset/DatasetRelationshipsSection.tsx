/**
 * The Relationships section of the dataset editor (#623, mock 09).
 *
 * A dataset that is not stored yet lists draft relationships: from a database
 * key, found by the AI or added by hand. The ticked ones are checked and
 * saved with it. A stored dataset lists the relationships the model has.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Box, Button, Checkbox, Chip, IconButton, Tooltip, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import {
  Add as AddIcon,
  ArrowForward as ArrowIcon,
  AutoAwesome as AiIcon,
  DeleteOutline as RemoveIcon,
  Edit as EditIcon,
  Storage as KeyIcon,
} from '@mui/icons-material';
import { listElements, type ModelElement } from '../../../../services/semanticModelElements';
import { MAX_DATASET_RELATIONSHIPS } from '../../../../services/semanticModelAuthoring';
import { ErrorBanner, ListSkeleton, StatusChip } from '../../../../ui';
import { ReviewStatusChip } from '../../review/ReviewParts';
import { cardinalityLabel, joinConditions } from '../../review/relationshipEvidence';
import { knectaValue } from '../../review/datasetDocument';
import { AiButton, CheckChip } from '../EditorParts';
import type { AiDraftState } from '../useAiDraft';
import { rowCheckView, rowFragment, type DatasetCheckResult, type DraftRelationship, type RowSource } from './datasetRelationships';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);
const mono = { fontFamily: 'monospace', overflowWrap: 'anywhere' } as const;

function Heading({ count, children }: { count: number | null; children?: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600, flex: '1 1 auto' }}>
        Relationships{' '}
        {count !== null && (
          <Box component="span" sx={{ color: 'text.secondary', fontWeight: 400 }}>
            · {count.toLocaleString('en-US')}
          </Box>
        )}
      </Typography>
      {children}
    </Box>
  );
}

/** `blocked` says why it cannot be used yet. */
function AddButton({ onClick, blocked }: { onClick: () => void; blocked: string | null }) {
  return (
    <Tooltip title={blocked ?? ''}>
      <span>
        <Button variant="outlined" startIcon={<AddIcon aria-hidden />} onClick={onClick} disabled={blocked !== null} sx={{ minHeight: { xs: 44, sm: 36 }, textTransform: 'none' }}>
          Add relationship
        </Button>
      </span>
    </Tooltip>
  );
}

const SOURCE: Record<RowSource, { label: string; color: 'info' | 'secondary' | 'default'; Icon: typeof KeyIcon }> = {
  foreign_key: { label: 'Database key', color: 'info', Icon: KeyIcon },
  ai: { label: 'AI', color: 'secondary', Icon: AiIcon },
  user: { label: 'By hand', color: 'default', Icon: EditIcon },
};

export interface DraftRelationshipsProps {
  rows: DraftRelationship[];
  /** The dataset's current name. */
  dataset: string;
  result: DatasetCheckResult | null;
  readOnly: boolean;
  onTick: (id: string, ticked: boolean) => void;
  onAdd: () => void;
  onEdit: (row: DraftRelationship) => void;
  onRemove: (row: DraftRelationship) => void;
  /** Null without an AI provider. */
  onDiscover: (() => void) | null;
  /** What the dataset needs before a relationship can be added or looked for; null when nothing. */
  blocked: string | null;
  ai: Pick<AiDraftState, 'loading' | 'error' | 'result'>;
}

export function DraftRelationships({ rows, dataset, result, readOnly, onTick, onAdd, onEdit, onRemove, onDiscover, blocked, ai }: DraftRelationshipsProps) {
  const ticked = rows.filter((r) => r.ticked).length;
  const over = ticked - MAX_DATASET_RELATIONSHIPS;
  const keys = rows.filter((r) => r.source === 'foreign_key').length;
  return (
    <Box component="section" aria-label="Relationships" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Heading count={rows.length}>
        {!readOnly && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            <AddButton onClick={onAdd} blocked={blocked} />
            {onDiscover && (
              <Tooltip title={blocked ?? ''}>
                <span>
                  <AiButton label="Discover with AI" active onClick={onDiscover} loading={ai.loading} disabled={blocked !== null} />
                </span>
              </Tooltip>
            )}
          </Box>
        )}
      </Heading>
      <Typography variant="body2" color="text.secondary">
        Saved together with the dataset. Each starts as Needs review.
      </Typography>

      {keys > MAX_DATASET_RELATIONSHIPS && (
        <Alert severity="info">
          The database declares {keys.toLocaleString('en-US')} keys between this table and the model. The first {MAX_DATASET_RELATIONSHIPS} are ticked, which is the most one save takes. Add the others from the
          Relationships tab afterwards.
        </Alert>
      )}
      {over > 0 && (
        <Alert severity="warning" role="alert">
          {ticked.toLocaleString('en-US')} relationships are ticked and one save takes at most {MAX_DATASET_RELATIONSHIPS}. Untick {over === 1 ? 'one' : over.toLocaleString('en-US')} of them to save.
        </Alert>
      )}
      {ai.error && <Alert severity="error">{ai.error}</Alert>}
      {ai.result && (
        <Typography variant="body2" color="text.secondary" role="status">
          {ai.result.drafts.length === 0 ? 'The AI found no other relationship.' : `The AI found ${plural(ai.result.drafts.length, 'candidate', 'candidates')}. Tick the ones to save.`}
          {ai.result.dropped.length > 0 && ` ${plural(ai.result.dropped.length, 'proposal was', 'proposals were')} left out because the model has no such dataset or column.`}
        </Typography>
      )}

      {rows.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ border: 1, borderStyle: 'dashed', borderColor: 'divider', borderRadius: 1, p: 2 }}>
          No relationships yet. They can also be added after the dataset is saved.
        </Typography>
      ) : (
        <Box component="ul" aria-label="Relationships of the dataset" sx={{ listStyle: 'none', m: 0, p: 0, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden', '& > li + li': { borderTop: 1, borderColor: 'divider' } }}>
          {rows.map((row) => (
            <Row key={row.id} row={row} rows={rows} dataset={dataset} result={result} readOnly={readOnly} onTick={onTick} onEdit={onEdit} onRemove={onRemove} />
          ))}
        </Box>
      )}
      {rows.length > 0 && (
        <Typography variant="caption" color="text.secondary">
          A check is read-only and shows counts only. Untick a relationship to leave it out of the save.
        </Typography>
      )}
    </Box>
  );
}

type RowProps = Pick<DraftRelationshipsProps, 'rows' | 'dataset' | 'result' | 'readOnly' | 'onTick' | 'onEdit' | 'onRemove'> & { row: DraftRelationship };

function Row({ row, rows, dataset, result, readOnly, onTick, onEdit, onRemove }: RowProps) {
  const f = rowFragment(row, dataset);
  const from = strings(f.from_columns);
  const to = strings(f.to_columns);
  const ends = `${String(f.from || '?')} to ${String(f.to || '?')}`;
  const check = rowCheckView(result, rows, row);
  const { label, color, Icon } = SOURCE[row.source];
  const failed = check.status === 'failed';
  const facts = [cardinalityLabel({ evidence: {}, summary: { cardinality: knectaValue(f, 'cardinality') as string | undefined } }), ...(row.source === 'foreign_key' ? ['Declared foreign key, no AI'] : [])];
  const toneColor = check.tone === 'error' ? 'error.main' : check.tone === 'warning' ? 'warning.main' : 'text.secondary';
  return (
    <Box
      component="li"
      data-check={check.status}
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '44px minmax(0, 1fr)', sm: '44px minmax(0, 1fr) auto auto' },
        columnGap: 1,
        rowGap: 0.75,
        alignItems: 'center',
        px: 1,
        py: 1.25,
        ...(failed ? { boxShadow: (t: Theme) => `inset 4px 0 0 ${t.palette.error.main}`, bgcolor: (t: Theme) => alpha(t.palette.error.main, 0.1) } : {}),
      }}
    >
      <Checkbox checked={row.ticked} disabled={readOnly} onChange={(e) => onTick(row.id, e.target.checked)} inputProps={{ 'aria-label': `Save ${ends} with the dataset` }} sx={{ width: 44, height: 44 }} />
      <Box sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <Box component="span" sx={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, fontWeight: 600, ...mono }}>
            {String(f.from || '?')}
            <ArrowIcon fontSize="small" color="action" titleAccess="to" />
            {String(f.to || '?')}
          </Box>
          <Chip size="small" variant="outlined" color={color} icon={<Icon aria-hidden />} label={label} />
        </Box>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          <Box component="span" sx={{ ...mono, color: 'text.primary' }}>
            {from.map((c, i) => `${c} = ${to[i] ?? '?'}`).join(', ') || 'No columns'}
          </Box>{' '}
          · {facts.join(' · ')}
        </Typography>
        {row.reason && (
          <Typography variant="body2" color="text.secondary" sx={{ display: 'flex', gap: 0.75, alignItems: 'flex-start', overflowWrap: 'anywhere' }}>
            <AiIcon color="secondary" aria-hidden sx={{ fontSize: 16, mt: '2px' }} />
            <span>{row.reason}</span>
          </Typography>
        )}
      </Box>
      <Box sx={{ gridColumn: { xs: 2, sm: 'auto' }, display: 'flex', flexDirection: { xs: 'row', sm: 'column' }, flexWrap: 'wrap', alignItems: { xs: 'center', sm: 'flex-end' }, gap: 0.5, maxWidth: { sm: 260 } }}>
        <CheckChip status={check.status} />
        {check.note && (
          <Typography variant="caption" sx={{ color: toneColor, textAlign: { sm: 'right' }, overflowWrap: 'anywhere' }}>
            {check.note}
          </Typography>
        )}
      </Box>
      {!readOnly && (
        <Box sx={{ gridColumn: { xs: 2, sm: 'auto' }, display: 'flex', width: { sm: 88 }, ...(row.source === 'user' ? {} : { display: { xs: 'none', sm: 'flex' } }) }}>
          {row.source === 'user' && (
            <>
              <Tooltip title="Edit relationship">
                <IconButton aria-label={`Edit relationship ${ends}`} onClick={() => onEdit(row)} sx={{ width: 44, height: 44 }}>
                  <EditIcon fontSize="small" />
                </IconButton>
              </Tooltip>
              <Tooltip title="Remove relationship">
                <IconButton aria-label={`Remove relationship ${ends}`} onClick={() => onRemove(row)} sx={{ width: 44, height: 44 }}>
                  <RemoveIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </>
          )}
        </Box>
      )}
    </Box>
  );
}

/** Most relationships listed for a stored dataset; the Relationships tab has the rest. */
const STORED_PAGE = 50;

export interface StoredRelationshipsProps {
  modelId: string;
  /** The stored key of the dataset. */
  dataset: string;
  /** A newer version lists them again. */
  modelVersion: number;
  /** Absent without the permission to write. */
  onAdd?: () => void;
  /** Why none can be added, whatever the state of the draft (no access to the connection). */
  addBlocked?: string | null;
  onEdit?: (relationship: ModelElement) => void;
  /** Why none can be added or edited now. */
  blocked: string | null;
}

export function StoredRelationships({ modelId, dataset, modelVersion, onAdd, onEdit, blocked, addBlocked = null }: StoredRelationshipsProps) {
  const [page, setPage] = useState<{ items: ModelElement[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    listElements(modelId, { kind: 'relationship', dataset, pageSize: STORED_PAGE })
      .then((p) => live && setPage(p))
      .catch((err) => live && setError(err instanceof Error ? err.message : 'The relationships could not be loaded'));
    return () => {
      live = false;
    };
  }, [modelId, dataset, modelVersion, attempt]);

  return (
    <Box component="section" aria-label="Relationships" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Heading count={page?.total ?? null}>{onAdd && <AddButton onClick={onAdd} blocked={addBlocked ?? blocked} />}</Heading>
      {error ? (
        <ErrorBanner error={error} onRetry={() => setAttempt((a) => a + 1)} />
      ) : !page ? (
        <ListSkeleton rows={2} />
      ) : page.items.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          The model has no relationship with this dataset.
        </Typography>
      ) : (
        <Box component="ul" aria-label="Relationships of the dataset" sx={{ listStyle: 'none', m: 0, p: 0, border: 1, borderColor: 'divider', borderRadius: 1, '& > li + li': { borderTop: 1, borderColor: 'divider' } }}>
          {page.items.map((r) => (
            <Box component="li" key={r.id} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', px: 2, py: 1.25 }}>
              <Box sx={{ flex: '1 1 240px', minWidth: 0 }}>
                <Typography variant="body2" sx={{ ...mono, fontWeight: 600 }}>
                  {r.name}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  <Box component="span" sx={mono}>
                    {joinConditions(r).join(', ')}
                  </Box>{' '}
                  · {cardinalityLabel(r)}
                </Typography>
              </Box>
              <ReviewStatusChip reviewStatus={r.reviewStatus} checkStatus={r.checkStatus} />
              {r.inModel ? <CheckChip status={r.checkStatus} /> : <StatusChip status="inconclusive" label="Not in the model" />}
              {onEdit && r.inModel && (
                <Tooltip title={blocked ?? 'Edit relationship'}>
                  <span>
                    <IconButton aria-label={`Edit relationship ${r.name}`} onClick={() => onEdit(r)} disabled={blocked !== null} sx={{ width: 44, height: 44 }}>
                      <EditIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
              )}
            </Box>
          ))}
        </Box>
      )}
      {page && page.total > page.items.length && (
        <Typography variant="caption" color="text.secondary">
          The first {page.items.length.toLocaleString('en-US')} of {page.total.toLocaleString('en-US')}. The Relationships tab lists all of them.
        </Typography>
      )}
    </Box>
  );
}
