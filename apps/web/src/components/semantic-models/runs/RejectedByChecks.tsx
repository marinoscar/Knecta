/**
 * "Rejected by checks" of a run report (SMQ.14): Kind, Element, Reason, one
 * page at a time. For the model's newest run the rows are the model's
 * elements that a check rejected (`GET /elements?status=rejected&check=failed`,
 * paged by the API). For an older run they are the rejected metrics its
 * report lists, paged here; its rejected relationships are only counted.
 */
import { useEffect, useState } from 'react';
import { Box, Card, CardContent, Paper, TablePagination, Typography } from '@mui/material';
import { listElements, type ModelElement } from '../../../services/semanticModelElements';
import type { SemanticModelRunReport } from '../../../services/semanticModelRuns';
import { ErrorBanner, ListSkeleton, ResponsiveList, type Column } from '../../../ui';
import { reasonSentence } from '../review/reasonSentences';
import { metricReasonCode, metricReasonParams } from '../review/metricEvidence';
import { CodeText } from '../review/ReviewParts';
import { n, plural } from './runReport';

/** Rows per page of the list. */
export const REJECTED_PAGE_SIZE = 10;

interface Row {
  id: string;
  kind: string;
  element: string;
  reason: string;
}

const KIND_WORD: Record<string, string> = { dataset: 'Dataset', field: 'Field', relationship: 'Relationship', metric: 'Metric' };

function elementName(e: ModelElement): string {
  if (e.kind === 'relationship' && e.summary.from && e.summary.to) {
    const from = `${e.summary.from}.${(e.summary.fromColumns ?? []).join(', ')}`;
    const to = `${e.summary.to}.${(e.summary.toColumns ?? []).join(', ')}`;
    return `${from} → ${to}`;
  }
  if (e.kind === 'field' && e.dataset) return `${e.dataset}.${e.name}`;
  return e.name;
}

function elementRow(e: ModelElement): Row {
  const code = e.kind === 'metric' ? metricReasonCode(e) : e.reasonCode;
  const params = e.kind === 'metric' ? metricReasonParams(e) : {};
  return {
    id: e.id,
    kind: KIND_WORD[e.kind] ?? e.kind,
    element: elementName(e),
    reason: reasonSentence(code, params) ?? 'A check failed; the element has no reason code.',
  };
}

const columns: Column<Row>[] = [
  { key: 'kind', header: 'Kind', width: 140, render: (r) => r.kind },
  { key: 'element', header: 'Element', render: (r) => <CodeText>{r.element}</CodeText> },
  { key: 'reason', header: 'Reason', grow: true, render: (r) => r.reason },
];

function card(r: Row) {
  return (
    <Card variant="outlined">
      <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
        <Typography variant="caption" color="text.secondary" component="p">
          {r.kind}
        </Typography>
        <CodeText>{r.element}</CodeText>
        <Typography variant="body2" sx={{ mt: 0.5 }}>
          {r.reason}
        </Typography>
      </CardContent>
    </Card>
  );
}

export function RejectedByChecks({ modelId, isLatest, report }: { modelId: string | null; isLatest: boolean; report: SemanticModelRunReport }) {
  const fromElements = Boolean(modelId && isLatest);
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!fromElements || !modelId) return;
    let live = true;
    setError(null);
    listElements(modelId, { status: 'rejected', check: 'failed', page: page + 1, pageSize: REJECTED_PAGE_SIZE })
      .then((res) => {
        if (!live) return;
        setRows(res.items.map(elementRow));
        setTotal(res.total);
      })
      .catch((err) => live && setError(err instanceof Error ? err.message : 'The rejected elements could not be loaded'));
    return () => {
      live = false;
    };
  }, [fromElements, modelId, page, reload]);

  // An older run: the rejected metrics its report lists
  const reportRows: Row[] = (report.metrics.items ?? [])
    .filter((i) => i.status === 'rejected')
    .map((i) => ({ id: i.name, kind: 'Metric', element: i.name, reason: reasonSentence(i.reasonCode ?? null) ?? 'A check failed.' }));
  const shown = fromElements ? rows : reportRows.slice(page * REJECTED_PAGE_SIZE, (page + 1) * REJECTED_PAGE_SIZE);
  const count = fromElements ? total : reportRows.length;

  return (
    <Paper variant="outlined" component="section" aria-labelledby="run-rejected-title" sx={{ p: { xs: 2, sm: 3 } }}>
      <Typography id="run-rejected-title" variant="h6" component="h3" sx={{ mb: 1.5 }}>
        Rejected by checks
      </Typography>
      {error ? (
        <ErrorBanner error={error} onRetry={() => setReload((k) => k + 1)} />
      ) : shown === null ? (
        <ListSkeleton rows={3} />
      ) : count === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No check rejected an element of this run.
        </Typography>
      ) : (
        <ResponsiveList
          aria-label="Rejected by checks"
          items={shown}
          columns={columns}
          getKey={(r) => r.id}
          renderCard={card}
          footer={
            count > REJECTED_PAGE_SIZE ? (
              <TablePagination
                component="div"
                count={count}
                page={page}
                onPageChange={(_, p) => setPage(p)}
                rowsPerPage={REJECTED_PAGE_SIZE}
                rowsPerPageOptions={[REJECTED_PAGE_SIZE]}
              />
            ) : undefined
          }
        />
      )}
      {!fromElements && report.relationships.rejected > 0 && (
        <Box sx={{ mt: 1.5 }}>
          <Typography variant="body2" color="text.secondary">
            {`This run also rejected ${plural(report.relationships.rejected, 'relationship', 'relationships')} by its proof. Only the newest run lists them by name.`}
          </Typography>
        </Box>
      )}
      {fromElements && count > 0 && (
        <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1 }}>
          {`${n(count)} in all. They are kept out of the model; accept one on its tab to restore it. A metric that does not run on the data source must pass a new check first.`}
        </Typography>
      )}
    </Paper>
  );
}
