import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Button,
  Card,
  CardActions,
  CardContent,
  IconButton,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Add as AddIcon,
  Delete as DeleteIcon,
  Edit as EditIcon,
  FactCheck as ValidateIcon,
  PauseCircleOutline as DisableIcon,
  PlayCircleOutline as EnableIcon,
  Verified as VerifiedIcon,
} from '@mui/icons-material';
import {
  createVerifiedQuery,
  deleteVerifiedQuery,
  getVerifiedQueries,
  updateVerifiedQuery,
  validateVerifiedQuery,
} from '../../services/api';
import type { VerifiedQuery } from '../../types';
import { useModelSources } from '../../hooks/useModelSources';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, StatusChip, useConfirm, type Column, RelativeTime } from '../../ui';
import { keyLabel } from '../semantic-models/modelSources';
import { VerifiedQueryDialog, describeSaveError, type VerifiedQueryFormValues } from './VerifiedQueryDialog';
import { VerifiedQuerySourceDialog } from './VerifiedQuerySourceDialog';
import { sourceRefusalOf, sourceRefusalText, type SourceRefusal } from './verifiedQuerySource';

export interface VerifiedQueriesPanelProps {
  ontologyId: string;
  /** The model of the ontology: gives the connections their names. */
  semanticModelId?: string | null;
  /** `ontologies:write`: add, edit, validate, disable and delete. */
  canWrite: boolean;
  /** Bumped by the page after a rebuild, so the list reloads. */
  reloadKey?: number;
  /** `?query=<id>`: shown first and marked (a link from the Ontology Doctor). */
  linkedId?: string | null;
  /** `&edit=1`: also opens the linked query's edit dialog, once (`ontologies:write`). */
  editLinked?: boolean;
  /** The link was read: the page drops `edit` from the address, so a reload does not open the dialog again. */
  onLinkRead?: () => void;
  /** A short message for the page's snackbar. */
  onNotify?: (message: string, severity: 'success' | 'error') => void;
}

const EMPTY_FORM: VerifiedQueryFormValues = { question: '', sql: '', notes: '' };


/** The status as a chip: active reads done, disabled reads stopped. */
function VerifiedStatus({ status }: { status: VerifiedQuery['status'] }) {
  return status === 'active' ? <StatusChip status="ready" label="Active" /> : <StatusChip status="cancelled" label="Disabled" />;
}

/**
 * The ontology's "Verified queries" tab (DA2.15): verified question and SQL
 * pairs the Data Agent uses as examples. Everyone with `ontologies:read`
 * sees the list; changes need `ontologies:write`.
 */
export function VerifiedQueriesPanel({ ontologyId, semanticModelId, canWrite, reloadKey = 0, linkedId = null, editLinked = false, onLinkRead, onNotify }: VerifiedQueriesPanelProps) {
  const confirm = useConfirm();
  const [items, setItems] = useState<VerifiedQuery[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ mode: 'add' } | { mode: 'edit'; item: VerifiedQuery } | null>(null);
  /** An action the API refused because the SQL does not tell its connection: it is tried again on the chosen one. */
  const [choice, setChoice] = useState<{ item: VerifiedQuery; refusal: SourceRefusal; retry: (sourceKey: string) => Promise<void> } | null>(null);
  const sources = useModelSources(semanticModelId, choice !== null || items.some((i) => i.sourceKey));

  /** Raised by every read and when the panel goes, so a late answer (also of another ontology) is dropped. */
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setError(null);
    try {
      const result = await getVerifiedQueries(ontologyId);
      if (id !== request.current) return;
      setItems(result.items);
    } catch (err) {
      if (id !== request.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load verified queries');
    }
    setLoaded(true);
  }, [ontologyId]);

  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load, reloadKey]);

  // A link to one query: open its editor once, or say that it is gone.
  const openedLink = useRef<string | null>(null);
  useEffect(() => {
    if (!loaded || error || !linkedId || openedLink.current === linkedId) return;
    openedLink.current = linkedId;
    const item = items.find((i) => i.id === linkedId);
    if (!item) onNotify?.('That verified query no longer exists', 'error');
    else if (editLinked && canWrite) setDialog({ mode: 'edit', item });
    if (editLinked) onLinkRead?.();
  }, [loaded, error, linkedId, items, editLinked, canWrite, onLinkRead, onNotify]);

  const shown = useMemo(() => (linkedId ? [...items].sort((a, b) => Number(b.id === linkedId) - Number(a.id === linkedId)) : items), [items, linkedId]);
  /** The linked query stands out in the list. */
  const linkedMark = (i: VerifiedQuery) => (i.id === linkedId ? { borderLeft: 3, borderColor: 'primary.main', pl: 1.5 } : {});

  const replace = (item: VerifiedQuery) => setItems((list) => list.map((i) => (i.id === item.id ? item : i)));

  const handleSubmit = async (values: VerifiedQueryFormValues) => {
    if (!dialog) return;
    const payload = {
      question: values.question,
      sql: values.sql,
      notes: values.notes || null,
      ...(values.sourceKey !== undefined ? { sourceKey: values.sourceKey } : {}),
    };
    if (dialog.mode === 'add') {
      const created = await createVerifiedQuery(ontologyId, payload);
      setItems((list) => [created, ...list]);
      onNotify?.('Verified query saved', 'success');
    } else {
      replace(await updateVerifiedQuery(ontologyId, dialog.item.id, payload));
      onNotify?.('Verified query updated', 'success');
    }
    setDialog(null);
  };

  /** `action` gets the connection a person chose, when the SQL does not tell it. */
  const runAction = async (item: VerifiedQuery, action: (sourceKey?: string) => Promise<void>, sourceKey?: string) => {
    setBusyId(item.id);
    try {
      await action(sourceKey);
      setChoice(null);
    } catch (err) {
      const refusal = sourceRefusalOf(err);
      if (refusal && refusal.kind !== 'cross_source') {
        setChoice({ item, refusal, retry: (key) => runAction(item, action, key) });
        return;
      }
      setChoice(null);
      if (refusal) {
        const known = await sources.load();
        onNotify?.(sourceRefusalText(refusal, (key) => keyLabel(key, known ?? [])), 'error');
        // Validating an active one also disabled it
        await load();
        return;
      }
      onNotify?.(describeSaveError(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleValidate = (item: VerifiedQuery) =>
    runAction(item, async (sourceKey) => {
      const { validation, item: updated } = await validateVerifiedQuery(ontologyId, item.id, sourceKey);
      replace(updated);
      onNotify?.(
        validation.ok
          ? 'The query passed the dry run'
          : `The query failed the dry run${item.status === 'active' ? ' and was disabled' : ''}: ${validation.error}`,
        validation.ok ? 'success' : 'error',
      );
    });

  const handleToggle = (item: VerifiedQuery) =>
    runAction(item, async (sourceKey) => {
      replace(await updateVerifiedQuery(ontologyId, item.id, { status: item.status === 'active' ? 'disabled' : 'active', ...(sourceKey ? { sourceKey } : {}) }));
    });

  const handleDelete = async (item: VerifiedQuery) => {
    const ok = await confirm({
      title: 'Delete verified query?',
      body: `“${item.question}” is no longer used as an example for this ontology. This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    await runAction(item, async () => {
      await deleteVerifiedQuery(ontologyId, item.id);
      setItems((list) => list.filter((i) => i.id !== item.id));
    });
  };

  const rowActions = (item: VerifiedQuery) =>
    canWrite ? (
      <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end' }}>
        <Tooltip title="Edit">
          <IconButton size="small" aria-label={`Edit ${item.question}`} disabled={busyId === item.id} onClick={() => setDialog({ mode: 'edit', item })}>
            <EditIcon />
          </IconButton>
        </Tooltip>
        <Tooltip title="Validate now (dry run)">
          <IconButton size="small" aria-label={`Validate ${item.question}`} disabled={busyId === item.id} onClick={() => void handleValidate(item)}>
            <ValidateIcon />
          </IconButton>
        </Tooltip>
        <Tooltip title={item.status === 'active' ? 'Disable' : 'Enable'}>
          <IconButton
            size="small"
            aria-label={`${item.status === 'active' ? 'Disable' : 'Enable'} ${item.question}`}
            disabled={busyId === item.id}
            onClick={() => void handleToggle(item)}
          >
            {item.status === 'active' ? <DisableIcon /> : <EnableIcon />}
          </IconButton>
        </Tooltip>
        <Tooltip title="Delete">
          <IconButton size="small" color="error" aria-label={`Delete ${item.question}`} disabled={busyId === item.id} onClick={() => void handleDelete(item)}>
            <DeleteIcon />
          </IconButton>
        </Tooltip>
      </Box>
    ) : null;

  const validationLine = (item: VerifiedQuery) => (
    <>
      <Typography variant="caption" color="text.secondary" component="p">
        Last validated: {item.lastValidatedAt ? <RelativeTime value={item.lastValidatedAt} /> : 'Never'}
      </Typography>
      {item.lastValidationError && (
        <Typography variant="caption" color="error" component="p" sx={{ overflowWrap: 'anywhere' }}>
          {item.lastValidationError}
        </Typography>
      )}
    </>
  );

  const connectionLine = (item: VerifiedQuery) =>
    item.sourceKey ? (
      <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
        Connection: {sources.nameOf(item.sourceKey)}
      </Typography>
    ) : null;

  const sqlPreview = (sql: string) => (
    <Typography
      variant="caption"
      component="pre"
      sx={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', m: 0, mt: 0.5, color: 'text.secondary', maxHeight: 96, overflow: 'hidden' }}
    >
      {sql}
    </Typography>
  );

  const columns: Column<VerifiedQuery>[] = [
    { key: 'status', header: 'Status', width: 120, render: (i) => <VerifiedStatus status={i.status} /> },
    {
      key: 'question',
      header: 'Question and SQL',
      grow: true,
      render: (i) => (
        <Box sx={{ minWidth: 0, ...linkedMark(i) }}>
          <Typography variant="body2" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
            {i.question}
          </Typography>
          {i.notes && (
            <Typography variant="caption" color="text.secondary" component="p">
              Notes: {i.notes}
            </Typography>
          )}
          {connectionLine(i)}
          {sqlPreview(i.sql)}
        </Box>
      ),
    },
    { key: 'validated', header: 'Validation', width: 220, render: validationLine },
    ...(canWrite ? [{ key: 'actions', header: 'Actions', align: 'right' as const, width: 180, render: rowActions }] : []),
  ];

  const renderCard = (i: VerifiedQuery) => (
    <Card variant="outlined" sx={{ borderColor: i.id === linkedId ? 'primary.main' : undefined }}>
      <CardContent sx={{ pb: 1 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', justifyContent: 'space-between' }}>
          <Typography variant="subtitle2" component="h3" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {i.question}
          </Typography>
          <VerifiedStatus status={i.status} />
        </Stack>
        {i.notes && (
          <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>
            Notes: {i.notes}
          </Typography>
        )}
        {connectionLine(i)}
        {sqlPreview(i.sql)}
        <Box sx={{ mt: 1 }}>{validationLine(i)}</Box>
      </CardContent>
      {canWrite && <CardActions sx={{ justifyContent: 'flex-end', pt: 0 }}>{rowActions(i)}</CardActions>}
    </Card>
  );

  const addAction = { key: 'add', label: 'Add verified query', Icon: AddIcon, onClick: () => setDialog({ mode: 'add' }), hidden: !canWrite };

  return (
    <Box>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mb: 2, alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 720 }}>
          Questions and SQL marked as correct for this ontology. The Data Agent retrieves similar ones as examples and
          labels answers that follow one “Based on a verified query”. Disabled queries are not used; a rebuild disables
          queries that no longer run.
        </Typography>
        {canWrite && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setDialog({ mode: 'add' })} sx={{ flexShrink: 0 }}>
            Add verified query
          </Button>
        )}
      </Stack>

      <ErrorBanner error={error} onRetry={() => void load()} />

      {!loaded ? (
        <ListSkeleton rows={3} />
      ) : items.length === 0 && !error ? (
        <EmptyState
          Icon={VerifiedIcon}
          title="No verified queries yet"
          body={canWrite ? 'Add one here, or use “Save as verified query” on an answer in a chat.' : undefined}
          action={canWrite ? addAction : undefined}
        />
      ) : (
        <ResponsiveList aria-label="Verified queries" items={shown} columns={columns} renderCard={renderCard} getKey={(i) => i.id} getLabel={(i) => i.question} />
      )}

      <VerifiedQueryDialog
        open={dialog !== null}
        title={dialog?.mode === 'edit' ? 'Edit verified query' : 'Add verified query'}
        initial={
          dialog?.mode === 'edit'
            ? { question: dialog.item.question, sql: dialog.item.sql, notes: dialog.item.notes ?? '', sourceKey: dialog.item.sourceKey ?? null }
            : EMPTY_FORM
        }
        onSubmit={handleSubmit}
        onClose={() => setDialog(null)}
        semanticModelId={semanticModelId}
      />
      {choice && (
        <VerifiedQuerySourceDialog
          key={`${choice.item.id}:${choice.refusal.kind}:${choice.refusal.sourceKeys.join()}`}
          question={choice.item.question}
          refusal={choice.refusal}
          sources={sources}
          busy={busyId === choice.item.id}
          onChoose={(sourceKey) => void choice.retry(sourceKey)}
          onClose={() => setChoice(null)}
        />
      )}
    </Box>
  );
}
