/** One concept and the data it comes from (BF.10): its table, a field per attribute, a join per relationship. */
import { useEffect, useId, useMemo, useRef } from 'react';
import { Check as CheckIcon, ArrowForward as NextIcon } from '@mui/icons-material';
import { Alert, Box, Button, Chip, Paper, Skeleton, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';

import type { ConnectData } from '../../../hooks/useConnectData';
import type { MatchStrength } from '../../../services/connectData';
import { ErrorBanner, useBreakpoint } from '../../../ui';
import { DataPicker, type DataOption } from './DataPicker';
import { OWN_CHOICE, STRENGTH, attributeReason, datasetReason, problemText, readsOtherText, relationshipReason } from './connectText';
import type { ConceptView } from './connectModel';

export function StrengthChip({ strength, own = false }: { strength: MatchStrength; own?: boolean }) {
  const { label, color } = STRENGTH[strength];
  return <Chip size="small" variant="outlined" color={own ? 'primary' : color} label={own ? OWN_CHOICE : label} />;
}

interface Row {
  key: string;
  what: React.ReactNode;
  picker: React.ReactNode;
  why: string;
  chip: React.ReactNode;
}

/** A table from `md` up, one block per row below. */
function Rows({ label, heads, rows, wide }: { label: string; heads: [string, string]; rows: Row[]; wide: boolean }) {
  if (!wide) {
    return (
      <Box component="ul" aria-label={label} sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {rows.map((r) => (
          <Box component="li" key={r.key} sx={{ py: 1.5, borderTop: 1, borderColor: 'divider' }}>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1, mb: 1 }}>
              <Typography component="div" variant="body1" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                {r.what}
              </Typography>
              {r.chip}
            </Box>
            {r.picker}
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75, overflowWrap: 'anywhere' }}>
              {r.why}
            </Typography>
          </Box>
        ))}
      </Box>
    );
  }
  return (
    <Table aria-label={label} sx={{ tableLayout: 'fixed', '& td, & th': { px: 1.5, overflowWrap: 'anywhere' } }}>
      <TableHead>
        <TableRow>
          <TableCell sx={{ width: '24%' }}>{heads[0]}</TableCell>
          <TableCell sx={{ width: '32%' }}>{heads[1]}</TableCell>
          <TableCell>Why</TableCell>
          <TableCell sx={{ width: 160 }}>Suggestion</TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.key}>
            <TableCell>{r.what}</TableCell>
            <TableCell>{r.picker}</TableCell>
            <TableCell sx={{ color: 'text.secondary' }}>{r.why}</TableCell>
            <TableCell>{r.chip}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export interface ConceptMatchProps {
  view: ConceptView;
  connect: ConnectData;
  /** The next concept to look at; null when none is left. */
  next: { label: string; open: () => void } | null;
}

export function ConceptMatch({ view, connect, next }: ConceptMatchProps) {
  const { isPhone, isDesktop } = useBreakpoint();
  const headingId = useId();
  const { data, fields, loadFields, readTable } = connect;
  const { concept, dataset, waiting, state } = view;
  const tableError = connect.tableErrors[concept];
  const busy = connect.applying;

  // A choice kept from an earlier visit, or one whose reading was cut short.
  useEffect(() => {
    if (waiting && !tableError) void readTable(concept);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [concept, dataset, waiting]);

  // A button that was pressed gives way to others, or is disabled: the focus goes to what comes next.
  const matchRef = useRef<HTMLElement>(null);
  const answered = useRef(false);
  useEffect(() => {
    if (!answered.current) return;
    answered.current = false;
    const next = state === 'confirmed' ? '[data-focus="confirmed"]' : dataset === null ? '[data-focus="table"] input' : '[data-focus="confirm"]';
    matchRef.current?.querySelector<HTMLElement>(next)?.focus();
  }, [state, dataset]);
  const answer = (change: () => void) => () => {
    answered.current = true;
    change();
  };

  const item = data?.items[concept];
  const tables = useMemo((): DataOption[] => {
    const first = item?.suggestion ? [item.suggestion, ...item.alternatives] : (item?.alternatives ?? []);
    const known = new Set(first.map((a) => a.dataset));
    return [...first.map((a) => ({ value: a.dataset, hint: a.strength === 'none' ? undefined : STRENGTH[a.strength].label })), ...(data?.datasets ?? []).filter((d) => !known.has(d)).map((d) => ({ value: d }))];
  }, [item, data?.datasets]);

  const known = dataset === null ? undefined : fields[dataset];
  const fieldOptions = useMemo(() => (known?.names ?? []).map((value) => ({ value })), [known]);
  const problems = connect.problems[concept] ?? [];
  const reason = dataset === null || waiting ? '' : datasetReason(view);

  const attributeRows = view.attributes.map((a): Row => ({
    key: a.attribute,
    what: a.label,
    picker: (
      <DataPicker
        label={`Field for ${a.label}`}
        value={a.field}
        options={fieldOptions}
        loading={!known?.names}
        error={known?.error}
        disabled={busy}
        onOpen={() => dataset !== null && loadFields(dataset)}
        onChange={(value) => connect.setField(concept, a.attribute, value)}
      />
    ),
    why: attributeReason(a),
    chip: <StrengthChip strength={a.strength} own={a.own} />,
  }));

  const relationshipRows = view.relationships.map((r): Row => {
    const several = r.options.length > 0;
    return {
      key: r.name,
      what: (
        <>
          {view.label} <em>{r.verb}</em> {r.conceptLabel}
        </>
      ),
      picker: several ? (
        <DataPicker
          label={`Join for ${view.label} ${r.verb} ${r.conceptLabel}`}
          value={r.value}
          options={r.options.map((j) => ({ value: j.name, hint: `${j.from} to ${j.to}` }))}
          disabled={busy}
          onChange={(value) => connect.setRelationship(concept, r.name, value)}
        />
      ) : (
        <Typography variant="body2" color="text.secondary">
          No data yet
        </Typography>
      ),
      why: [relationshipReason(r), readsOtherText(view.label, r)].filter(Boolean).join('. '),
      chip: <StrengthChip strength={r.strength} own={r.own} />,
    };
  });

  return (
    <Paper ref={matchRef} component="section" variant="outlined" aria-labelledby={headingId} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 1 }}>
        <Typography id={headingId} variant="h6" component="h2" tabIndex={-1} data-testid="match-heading" sx={{ overflowWrap: 'anywhere', '&:focus': { outline: 'none' } }}>
          {view.label}
        </Typography>
        <Typography color="text.secondary">comes from</Typography>
        <Box data-focus="table" sx={{ width: { xs: '100%', sm: 320 }, minWidth: 0 }}>
          <DataPicker label={`Table for ${view.label}`} value={dataset} options={tables} disabled={busy} onChange={(value) => connect.setDataset(concept, value)} />
        </Box>
        {!waiting && <StrengthChip strength={view.strength} own={view.ownDataset} />}
      </Box>

      {reason && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5, overflowWrap: 'anywhere' }}>
          {reason}
        </Typography>
      )}
      {state === 'again' && !waiting && (
        <Alert severity="warning" role="status" sx={{ mt: 2 }}>
          Something changed since you confirmed this concept, here or in a concept it is related to. Check it, then confirm it again.
        </Alert>
      )}
      {problems.length > 0 && (
        <Alert severity="error" role="alert" sx={{ mt: 2 }}>
          {problems.map((p, i) => (
            <Typography key={i} variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              {p.attribute && p.code !== 'ATTRIBUTE_NOT_FOUND' ? `${view.attributes.find((a) => a.attribute === p.attribute)?.label ?? p.attribute}: ` : ''}
              {problemText(p)}
            </Typography>
          ))}
        </Alert>
      )}

      {dataset === null && (
        <Typography sx={{ mt: 2 }}>
          {view.ownDataset || !item?.alternatives.length ? 'Choose a table if you know where this is kept. Without one, the concept stays as it is, with no data yet.' : 'No table fits well. Choose one if you know where this is kept.'}
        </Typography>
      )}
      {waiting && !tableError && (
        <Box role="status" aria-label="Reading the table" sx={{ mt: 2 }}>
          <Skeleton height={44} />
          <Skeleton height={44} />
          <Skeleton height={44} />
        </Box>
      )}
      {waiting && tableError && (
        <Box sx={{ mt: 2 }}>
          <ErrorBanner error={tableError} onRetry={() => void readTable(concept)} />
        </Box>
      )}

      {attributeRows.length > 0 && (
        <Box sx={{ mt: 2 }}>
          {!isDesktop && (
            <Typography variant="subtitle1" component="h3" sx={{ mb: 1 }}>
              Attributes
            </Typography>
          )}
          <Rows label={`Attributes of ${view.label}`} heads={['Business attribute', 'Field in the data']} rows={attributeRows} wide={isDesktop} />
        </Box>
      )}
      {relationshipRows.length > 0 && (
        <Box sx={{ mt: 3 }}>
          <Typography variant="subtitle1" component="h3" sx={{ mb: 1 }}>
            Relationships
          </Typography>
          <Rows label={`Relationships of ${view.label}`} heads={['Relationship', 'How the data joins them']} rows={relationshipRows} wide={isDesktop} />
        </Box>
      )}

      <Box sx={{ mt: 3, display: 'flex', flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1, justifyContent: 'space-between', '& .MuiButton-root': { minHeight: 44 } }}>
        {state === 'confirmed' ? (
          <Button disabled={busy} onClick={answer(() => connect.takeBack(concept))}>
            Take back
          </Button>
        ) : (
          <Button disabled={busy || dataset === null} onClick={answer(() => connect.setDataset(concept, null))}>
            Not this table
          </Button>
        )}
        {state === 'confirmed' ? (
          <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { sm: 'center' }, gap: 1.5 }}>
            <Typography role={next ? 'status' : undefined} tabIndex={-1} data-focus={next ? undefined : 'confirmed'} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, outline: 'none' }}>
              <CheckIcon color="success" fontSize="small" aria-hidden />
              {view.label} is confirmed
            </Typography>
            {next && (
              <Button data-focus="confirmed" variant="outlined" endIcon={<NextIcon />} fullWidth={isPhone} onClick={next.open}>
                Next: {next.label}
              </Button>
            )}
          </Box>
        ) : (
          <Button data-focus="confirm" variant="outlined" startIcon={<CheckIcon />} disabled={busy || dataset === null || waiting} onClick={answer(() => connect.confirm(concept))}>
            Confirm {view.label}
          </Button>
        )}
      </Box>
    </Paper>
  );
}
