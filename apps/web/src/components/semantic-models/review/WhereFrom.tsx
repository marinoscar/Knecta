/**
 * "Where this comes from" of an element (#1348): one line per source, as code
 * recorded it when the model was generated. A line of the context opens the
 * passage. Nothing is shown when nothing is known, as for an element a person
 * added. Whoever sees an element may read the context: both need
 * `semantic_models:read`.
 */
import { useState } from 'react';
import { Box, Link, Skeleton, Typography } from '@mui/material';
import {
  BarChart as ProfileIcon,
  Code as SqlIcon,
  History as HistoryIcon,
  InsertDriveFileOutlined as DocumentIcon,
  StickyNote2Outlined as NoteIcon,
  StorageOutlined as CatalogIcon,
  TableViewOutlined as ViewIcon,
} from '@mui/icons-material';
import type { ModelElement, ProvenanceKind } from '../../../services/semanticModelElements';
import { ContextSectionDialog } from './ContextSectionDialog';
import { provenanceLines, type ProvenanceLine } from './provenanceText';
import { PanelField } from './ReviewParts';
import { useContextPartNames } from './useContextPartNames';

const ICONS: Record<ProvenanceKind, typeof NoteIcon> = {
  note: NoteIcon,
  document: DocumentIcon,
  view: ViewIcon,
  sql_file: SqlIcon,
  query_history: HistoryIcon,
  catalog: CatalogIcon,
  profile: ProfileIcon,
};

export function WhereFrom({ modelId, element }: { modelId: string; element: Pick<ModelElement, 'provenance'> }) {
  const entries = element.provenance ?? [];
  const names = useContextPartNames(modelId, entries);
  const [opened, setOpened] = useState<ProvenanceLine | null>(null);
  const lines = names === undefined ? null : provenanceLines(entries, names);
  if (entries.length === 0 || lines?.length === 0) return null;

  return (
    <PanelField label="Where this comes from">
      {lines === null ? (
        <Box role="status" aria-label="Loading" aria-busy="true">
          {entries.map((_, i) => (
            <Skeleton key={i} variant="text" width="70%" />
          ))}
        </Box>
      ) : (
        <Box component="ul" aria-label="Where this comes from" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: { xs: 0, md: 0.5 } }}>
          {lines.map((line) => {
            const Icon = ICONS[line.kind];
            return (
              <Box component="li" key={`${line.text}:${line.sectionId ?? ''}`} sx={{ display: 'flex', gap: 1, alignItems: 'center', minHeight: line.sectionId ? { xs: 44, md: 24 } : 24 }}>
                <Icon aria-hidden fontSize="small" sx={{ color: 'text.secondary', flexShrink: 0 }} />
                {line.sectionId ? (
                  <Link
                    component="button"
                    type="button"
                    variant="body2"
                    onClick={() => setOpened(line)}
                    sx={{ minWidth: 0, minHeight: { xs: 44, md: 24 }, textAlign: 'left', overflowWrap: 'anywhere' }}
                  >
                    {line.text}
                  </Link>
                ) : (
                  <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                    {line.text}
                  </Typography>
                )}
              </Box>
            );
          })}
        </Box>
      )}
      {opened?.sectionId && <ContextSectionDialog key={opened.sectionId} modelId={modelId} sectionId={opened.sectionId} title={opened.text} onClose={() => setOpened(null)} />}
    </PanelField>
  );
}
