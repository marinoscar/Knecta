/**
 * Schema changes (SMQ.16): `GET /semantic-models/:id/drift` compares the
 * model with the live catalog (read-only, no model call) and lists new
 * tables, removed tables, new and removed columns and changed types.
 *
 * - New tables can be added (a regeneration with scope `new_tables`).
 * - Datasets with column changes can be regenerated (scope `datasets`).
 * - A catalog read that failed is shown as such: an inconclusive check never
 *   reads "No changes". `partial` says which part was not read.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  FormGroup,
  Typography,
} from '@mui/material';
import { Refresh as RefreshIcon } from '@mui/icons-material';
import { driftChangeCount, getSchemaDrift, type SchemaDrift } from '../../../services/semanticModelRegeneration';
import { ErrorBanner, ListSkeleton, useBreakpoint } from '../../../ui';
import { reasonSentence } from '../review/reasonSentences';
import type { RegenerationTarget } from './RegenerateDialog';

export interface SchemaDriftDialogProps {
  open: boolean;
  modelId: string;
  /** `semantic_models:generate`: the add and regenerate buttons. */
  canGenerate: boolean;
  onClose: () => void;
  /** Start a regeneration (the dialog closes first). */
  onRegenerate: (target: RegenerationTarget) => void;
  /** #623: make the dataset of one new table from the catalog, without AI (the dialog closes first). Left out without `semantic_models:write`. */
  onAddDataset?: (table: string) => void;
}

const n = (x: number) => x.toLocaleString('en-US');

function Section({ title, count, children, action }: { title: string; count: number; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Box component="section" aria-label={title} sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, justifyContent: 'space-between' }}>
        <Typography variant="subtitle2" component="h3">
          {title} ({n(count)})
        </Typography>
        {action}
      </Box>
      {children}
    </Box>
  );
}

const Mono = ({ children }: { children: React.ReactNode }) => (
  <Box component="span" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
    {children}
  </Box>
);

/** The headline of a drift result: never "no changes" when a read failed. */
export function driftHeadline(d: SchemaDrift): { severity: 'success' | 'info' | 'warning'; title: string; body: string } {
  const changes = driftChangeCount(d);
  if (d.status === 'inconclusive') {
    return {
      severity: 'warning',
      title: 'Could not check the database',
      body: 'Knecta could not read the catalog, so it does not know whether the tables changed. Check the connection, then check again.',
    };
  }
  const unread = d.inconclusiveTables.length + d.schemas.filter((s) => s.status === 'inconclusive').length;
  if (d.status === 'partial') {
    return {
      severity: 'warning',
      title: changes > 0 ? `${n(changes)} ${changes === 1 ? 'change' : 'changes'} found; part of the database was not checked` : 'Part of the database was not checked',
      body: `${n(unread)} ${unread === 1 ? 'listing' : 'listings'} could not be read. ${changes > 0 ? 'The changes below cover only what was read.' : 'No change was found in what was read, but the rest is unknown.'}`,
    };
  }
  if (changes === 0) return { severity: 'success', title: 'No changes found', body: 'Every table and column of the model matches the database.' };
  return { severity: 'info', title: `${n(changes)} ${changes === 1 ? 'change' : 'changes'} found`, body: 'The model was built from an earlier shape of these tables.' };
}

export function SchemaDriftDialog({ open, modelId, canGenerate, onClose, onRegenerate, onAddDataset }: SchemaDriftDialogProps) {
  const { isPhone } = useBreakpoint();
  const [drift, setDrift] = useState<SchemaDrift | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const d = await getSchemaDrift(modelId);
      setDrift(d);
      setPicked(d.newTables.map((t) => t.table));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The schema check failed');
    } finally {
      setLoading(false);
    }
  }, [modelId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  // Datasets whose columns changed: regenerate them to take the change in
  const changedDatasets = useMemo(() => {
    if (!drift) return [];
    return [...new Set([...drift.newColumns, ...drift.removedColumns, ...drift.changedTypes].map((c) => c.dataset))].sort();
  }, [drift]);

  const go = (target: RegenerationTarget) => {
    onClose();
    onRegenerate(target);
  };

  const head = drift ? driftHeadline(drift) : null;

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md" fullScreen={isPhone} aria-labelledby="schema-drift-title">
      <DialogTitle id="schema-drift-title">Schema changes</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
        <Typography variant="body2" color="text.secondary">
          Compares the model with the tables in the database now. It reads the catalog only: no data and no language model.
        </Typography>
        {error ? (
          <ErrorBanner error={error} onRetry={() => void load()} />
        ) : loading && !drift ? (
          <ListSkeleton rows={4} />
        ) : drift && head ? (
          <>
            <Alert severity={head.severity} role="status">
              <AlertTitle>{head.title}</AlertTitle>
              {head.body}
            </Alert>

            {(drift.schemas.some((s) => s.status === 'inconclusive') || drift.inconclusiveTables.length > 0) && (
              <Section title="Not checked" count={drift.schemas.filter((s) => s.status === 'inconclusive').length + drift.inconclusiveTables.length}>
                <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                  {drift.schemas
                    .filter((s) => s.status === 'inconclusive')
                    .map((s) => (
                      <Typography component="li" variant="body2" key={`schema:${s.schema}`}>
                        Schema <Mono>{s.schema}</Mono>: {reasonSentence(s.reasonCode ?? 'discovery_failed')}
                      </Typography>
                    ))}
                  {drift.inconclusiveTables.map((t) => (
                    <Typography component="li" variant="body2" key={`table:${t.table}`}>
                      <Mono>{t.table}</Mono> ({t.dataset}): {reasonSentence(t.reasonCode)}
                    </Typography>
                  ))}
                </Box>
              </Section>
            )}

            {drift.newTables.length > 0 && (
              <Section
                title="New tables"
                count={drift.counts.newTables}
                action={
                  canGenerate && (
                    <Button variant="contained" size="small" disabled={picked.length === 0} onClick={() => go({ scope: 'new_tables', tables: picked })} sx={{ minHeight: 44 }}>
                      {picked.length === drift.newTables.length ? 'Add the new tables' : `Add ${n(picked.length)} selected`}
                    </Button>
                  )
                }
              >
                {/* A wrapping column measures a row at its narrowest and leaves a gap under it */}
                <FormGroup sx={{ flexWrap: 'nowrap' }}>
                  {drift.newTables.map((t) => (
                    <Box key={t.table} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
                      <FormControlLabel
                        disabled={!canGenerate}
                        slotProps={{ typography: { variant: 'body2' } }}
                        sx={{ minHeight: 44, mr: 0, flex: '1 1 220px', minWidth: 0 }}
                        control={
                          <Checkbox
                            checked={picked.includes(t.table)}
                            onChange={(e) => setPicked((p) => (e.target.checked ? [...p, t.table] : p.filter((x) => x !== t.table)))}
                            sx={{ width: 44, height: 44 }}
                          />
                        }
                        label={
                          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', minWidth: 0 }}>
                            <Mono>{t.table}</Mono>
                            {t.type && t.type !== 'TABLE' && <Chip size="small" variant="outlined" label={t.type.toLowerCase()} />}
                            {t.previouslyFailed && <Chip size="small" color="warning" variant="outlined" label="Failed in an earlier run" />}
                          </Box>
                        }
                      />
                      {onAddDataset && (
                        <Button
                          size="small"
                          onClick={() => {
                            onClose();
                            onAddDataset(t.table);
                          }}
                          aria-label={`Add ${t.table} without AI`}
                          sx={{ minHeight: 44 }}
                        >
                          Add without AI
                        </Button>
                      )}
                    </Box>
                  ))}
                </FormGroup>
              </Section>
            )}

            {drift.removedTables.length > 0 && (
              <Section title="Tables no longer in the database" count={drift.counts.removedTables}>
                <Typography variant="body2" color="text.secondary">
                  Their datasets stay in the model until you reject them. Questions that use them will fail.
                </Typography>
                <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                  {drift.removedTables.map((t) => (
                    <Typography component="li" variant="body2" key={t.table}>
                      <Mono>{t.dataset}</Mono> (<Mono>{t.table}</Mono>)
                    </Typography>
                  ))}
                </Box>
              </Section>
            )}

            {changedDatasets.length > 0 && (
              <Section
                title="Column changes"
                count={drift.counts.newColumns + drift.counts.removedColumns + drift.counts.changedTypes}
                action={
                  canGenerate && (
                    <Button variant="outlined" size="small" onClick={() => go({ scope: 'datasets', datasets: changedDatasets })} sx={{ minHeight: 44 }}>
                      {changedDatasets.length === 1 ? `Regenerate ${changedDatasets[0]}` : `Regenerate ${n(changedDatasets.length)} datasets`}
                    </Button>
                  )
                }
              >
                <Box component="ul" sx={{ m: 0, pl: 2.5, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                  {drift.newColumns.map((c) => (
                    <Typography component="li" variant="body2" key={`new:${c.dataset}.${c.column}`}>
                      New column <Mono>{`${c.dataset}.${c.column}`}</Mono> ({c.dataType})
                    </Typography>
                  ))}
                  {drift.removedColumns.map((c) => (
                    <Typography component="li" variant="body2" key={`gone:${c.field}`}>
                      Column removed: <Mono>{c.field}</Mono>. The field is kept and flagged when the dataset is regenerated.
                    </Typography>
                  ))}
                  {drift.changedTypes.map((c) => (
                    <Typography component="li" variant="body2" key={`type:${c.field}`}>
                      Type changed: <Mono>{c.field}</Mono> from <Mono>{c.modelType}</Mono> to <Mono>{c.liveType}</Mono>
                    </Typography>
                  ))}
                </Box>
              </Section>
            )}

            {drift.uncheckedFields > 0 && (
              <Typography variant="body2" color="text.secondary">
                {n(drift.uncheckedFields)} {drift.uncheckedFields === 1 ? 'field has' : 'fields have'} a computed expression, so there is no column to compare.
              </Typography>
            )}
            <Typography variant="caption" color="text.secondary">
              Checked {new Date(drift.checkedAt).toLocaleString()} against model version {drift.modelVersion}.
            </Typography>
          </>
        ) : null}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, gap: 1, flexWrap: 'wrap' }}>
        <Button startIcon={<RefreshIcon aria-hidden />} onClick={() => void load()} disabled={loading} sx={{ minHeight: 44 }}>
          {loading ? 'Checking…' : 'Check again'}
        </Button>
        <Button variant="outlined" onClick={onClose} sx={{ minHeight: 44 }}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
