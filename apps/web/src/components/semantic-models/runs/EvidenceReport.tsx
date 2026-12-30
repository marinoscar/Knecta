/** What a finished run read: its context (#1339), then query history (#1349), views and SQL files (#1347): how much of each was read, why the rest was not, and what was found. And what it could not use of the context. */
import { useEffect, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { getEvidenceSummary, type EvidenceSourceReport, type RunEvidenceReport } from '../../../services/semanticModelEvidence';
import type { RunContextReport } from '../../../services/semanticModelRuns';
import { getGenerationContext } from '../../../services/semanticModelSuggestions';
import type { SemanticModelSource } from '../../../types';
import { keyLabel } from '../modelSources';
import { CLAIM_LABELS, contextNotUsed, contextRows, evidenceCount, evidenceNotes, namedParts, readingSentence } from './evidenceText';
import { n, plural } from './runReport';

/** Sources listed; the rest are counted. */
const LISTED = 10;

/** The names of the SQL files that are still in the context, by part. A report holds only their ids. */
function useFileNames(modelId: string | null, wanted: boolean): Map<string, string> {
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!modelId || !wanted) return;
    let live = true;
    getEvidenceSummary(modelId)
      .then(({ sources }) => live && setNames(new Map(sources.flatMap((s) => (s.partId && s.title ? [[s.partId, s.title] as const] : [])))))
      // The files are then numbered
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [modelId, wanted]);
  return names;
}

/** The names of the files of the context, by part; asked for only when the report names one. */
export function useContextFileNames(modelId: string | null, context: RunContextReport | null): Map<string, string> {
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const wanted = context !== null && namedParts(context).length > 0;
  useEffect(() => {
    if (!modelId || !wanted) return;
    let live = true;
    getGenerationContext(modelId)
      .then(({ parts }) => live && setNames(new Map((parts ?? []).flatMap((p) => (p.fileName || p.title ? [[p.id, p.fileName || p.title] as const] : [])))))
      // They are then "A file"
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [modelId, wanted]);
  return names;
}

/** `tables`: "11, on 3 connections". */
export function ContextReadReport({ context, tables }: { context: RunContextReport; tables: string }) {
  return (
    <>
      <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', rowGap: 1, columnGap: 2 }}>
        {([['Tables', tables], ...contextRows(context)] as const).map(([k, v]) => (
          <Box key={k} sx={{ display: 'contents' }}>
            <Typography component="dt" variant="body2" color="text.secondary">
              {k}
            </Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
              {v}
            </Typography>
          </Box>
        ))}
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
        {readingSentence(context)}
      </Typography>
    </>
  );
}

export function ContextNotUsed({ context, names }: { context: RunContextReport; names: ReadonlyMap<string, string> }) {
  return (
    <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {contextNotUsed(context, names).map((note, i) => (
        <Typography key={i} component="li" variant="body2" sx={{ color: note.warning ? 'warning.main' : 'text.secondary', overflowWrap: 'anywhere' }}>
          {note.text}
        </Typography>
      ))}
    </Box>
  );
}

export function EvidenceReport({ evidence, modelId, sources }: { evidence: RunEvidenceReport; modelId: string | null; sources: readonly SemanticModelSource[] }) {
  const views = evidence.sources.filter((s) => s.sourceKind === 'view');
  const files = evidence.sources.filter((s) => s.sourceKind === 'sql_file');
  const histories = evidence.sources.filter((s) => s.sourceKind === 'query_history');
  const names = useFileNames(modelId, files.length > 0);

  const row = (source: EvidenceSourceReport, label: string, connection = '') => ({ id: `${source.sourceKind}:${source.sourceKey ?? source.partId}`, label, count: evidenceCount(source), notes: evidenceNotes(source, connection) });
  const connectionOf = (s: EvidenceSourceReport) => (s.sourceKey ? keyLabel(s.sourceKey, sources) : 'the connection');
  const rows = [
    ...histories.map((s) => row(s, histories.length > 1 ? `Query history of ${connectionOf(s)}` : 'Query history', connectionOf(s))),
    ...views.map((s) => row(s, views.length > 1 ? `Views of ${connectionOf(s)}` : 'Views', connectionOf(s))),
    ...files.map((s, i) => {
      const name = s.partId ? names.get(s.partId) : undefined;
      return row(s, name ? `SQL file ${name}` : files.length > 1 ? `SQL file ${n(i + 1)}` : 'SQL file');
    }),
  ];
  // With many files, those that need a word come first
  const listed = rows.length > LISTED ? [...rows].sort((a, b) => Number(b.notes.length > 0) - Number(a.notes.length > 0)).slice(0, LISTED) : rows;
  const found = CLAIM_LABELS.filter(([kind]) => (evidence.claims[kind] ?? 0) > 0);

  return (
    <>
      <Box component="ul" aria-label={histories.length > 0 ? 'Query history, views and SQL files' : 'Views and SQL files'} sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {listed.map((r) => (
          <Box component="li" key={r.id}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
              <Typography variant="body2" color="text.secondary" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                {r.label}
              </Typography>
              <Typography variant="body2" sx={{ flexShrink: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {r.count}
              </Typography>
            </Box>
            {r.notes.map((note) => (
              <Typography key={note.text} variant="body2" sx={{ mt: 0.5, color: note.warning ? 'warning.main' : 'text.secondary', overflowWrap: 'anywhere' }}>
                {note.text}
              </Typography>
            ))}
          </Box>
        ))}
        {rows.length > listed.length && (
          <Typography component="li" variant="body2" color="text.secondary">
            {`${plural(rows.length - listed.length, 'more source is', 'more sources are')} not listed.`}
          </Typography>
        )}
      </Box>
      <Box sx={{ mt: 2, pt: 2, borderTop: 1, borderColor: 'divider' }}>
        {found.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            Nothing about the tables of this run was found in this SQL.
          </Typography>
        ) : (
          <>
            <Typography variant="subtitle2" component="h4" sx={{ mb: 1 }}>
              Found in this SQL
            </Typography>
            <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', rowGap: 1, columnGap: 2 }}>
              {found.map(([kind, label]) => (
                <Box key={kind} sx={{ display: 'contents' }}>
                  <Typography component="dt" variant="body2" color="text.secondary">
                    {label}
                  </Typography>
                  <Typography component="dd" variant="body2" sx={{ m: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                    {n(evidence.claims[kind] ?? 0)}
                  </Typography>
                </Box>
              ))}
            </Box>
          </>
        )}
      </Box>
    </>
  );
}
