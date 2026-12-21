/**
 * The Data tab of the concept drawer (BO.10): where the concept comes from.
 * A summary line, the mapping and semantic model names, a table of business
 * item → source expression → status with the reason in words, and the
 * concept mapping as read-only YAML. Meaning first, data last: this is the
 * only tab that names tables.
 */
import { useMemo } from 'react';
import { dump } from 'js-yaml';
import { Box, Button, Paper, Typography, useTheme } from '@mui/material';
import CodeMirror from '@uiw/react-codemirror';
import { yaml } from '@codemirror/lang-yaml';
import type { ConceptDetail, ConceptMappingResponse, ConceptRelationshipView, MappingStatus, MappingStatusReason } from '../../../services/businessOntology';
import { ErrorBanner, ResponsiveList, type Column } from '../../../ui';
import {
  attributeLabel,
  conceptLabel,
  dataSummaryText,
  identifiedBy,
  mappingSources,
  reasonText,
  type ValueTypeInfo,
} from './conceptDetailModel';
import { Code, MappingStatusLabel, SectionHeading, Wrap } from './ConceptDrawerParts';

interface DataRow {
  key: string;
  label: string;
  note?: string;
  expressions: string[];
  status: MappingStatus | null;
  reason: MappingStatusReason | null;
  calculated: boolean;
}

export function dataRows(detail: ConceptDetail, mapping: ConceptMappingResponse | null, valueTypes: Record<string, ValueTypeInfo>): DataRow[] {
  const sources = mappingSources(mapping?.mapping);
  const byName = new Map([...detail.attributes, ...detail.flags, ...detail.links].map((r) => [r.name, r]));
  const ids = identifiedBy(detail).map((n) => {
    const rel = byName.get(n);
    return rel ? attributeLabel(rel, valueTypes) : n;
  });
  const row = (rel: ConceptRelationshipView, label: string): DataRow => ({
    key: rel.key,
    label,
    expressions: sources.relationships[rel.name] ?? [],
    status: rel.status ?? null,
    reason: rel.statusReason ?? null,
    calculated: rel.calculated,
  });
  return [
    {
      key: `concept:${detail.name}`,
      label: conceptLabel(detail),
      note: ids.length > 0 ? `identified by ${ids.join(', ')}` : undefined,
      expressions: sources.object,
      status: detail.status ?? null,
      reason: detail.statusReason ?? null,
      calculated: detail.calculated,
    },
    ...[...detail.attributes, ...detail.flags].map((rel) => row(rel, attributeLabel(rel, valueTypes))),
    ...detail.links.map((rel) => row(rel, rel.verbalizes[0] ? rel.verbalizes[0].replace(/^\s*\{[^}]+\}\s*/, '').replace(/\{([^}:]+)(?::[^}]+)?\}/g, '$1') : rel.name)),
  ];
}

function StatusCell({ row }: { row: DataRow }) {
  const reason = row.calculated ? null : reasonText(row.status, row.reason);
  return (
    <Box sx={{ minWidth: 0 }}>
      <MappingStatusLabel status={row.status} calculated={row.calculated} />
      {reason && (
        <Typography variant="caption" color="text.secondary" component="p" sx={{ overflowWrap: 'break-word' }}>
          {reason}
        </Typography>
      )}
    </Box>
  );
}

function ItemCell({ row }: { row: DataRow }) {
  return (
    <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
      <Box component="strong">{row.label}</Box>
      {row.note && (
        <Box component="span" sx={{ color: 'text.secondary' }}>
          {' '}
          · {row.note}
        </Box>
      )}
    </Typography>
  );
}

function SourceCell({ row }: { row: DataRow }) {
  if (row.expressions.length === 0) return <Typography variant="body2" color="text.secondary">—</Typography>;
  return (
    <Box sx={{ color: 'text.secondary' }}>
      {row.expressions.map((e) => (
        <Code key={e} block>
          {e}
        </Code>
      ))}
    </Box>
  );
}

const columns: Column<DataRow>[] = [
  { key: 'item', header: 'Business item', width: '32%', render: (r) => <Wrap><ItemCell row={r} /></Wrap> },
  { key: 'source', header: 'Comes from', grow: true, width: '38%', render: (r) => <Wrap><SourceCell row={r} /></Wrap> },
  { key: 'data', header: 'Data', width: '30%', render: (r) => <Wrap><StatusCell row={r} /></Wrap> },
];

export interface ConceptDataTabProps {
  detail: ConceptDetail;
  mapping: ConceptMappingResponse | null;
  mappingError?: string | null;
  valueTypes: Record<string, ValueTypeInfo>;
  /** Name of the mapping document (`<ontology>_mapping`). */
  mappingName?: string | null;
  semanticModelName?: string | null;
  canWrite: boolean;
  /** "Edit mapping" (BO.11); disabled until wired. */
  onEditMapping?: () => void;
  onOpenPhysical?: () => void;
}

export function ConceptDataTab({ detail, mapping, mappingError, valueTypes, mappingName, semanticModelName, canWrite, onEditMapping, onOpenPhysical }: ConceptDataTabProps) {
  const theme = useTheme();
  const rows = useMemo(() => dataRows(detail, mapping, valueTypes), [detail, mapping, valueTypes]);
  const yamlText = useMemo(() => (mapping?.mapping ? dump([mapping.mapping], { noRefs: true, lineWidth: -1 }) : ''), [mapping]);

  return (
    <Box>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {dataSummaryText(detail)}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {mappingName ? (
            <>
              From the mapping <Code>{mappingName}</Code>
            </>
          ) : (
            'From the mapping'
          )}
          {semanticModelName ? (
            <>
              , onto the semantic model <Code>{semanticModelName}</Code>
            </>
          ) : null}
          . The business model does not change when the data does.
        </Typography>
      </Paper>

      <SectionHeading>Where it comes from</SectionHeading>
      <ResponsiveList
        aria-label="Where it comes from"
        items={rows}
        columns={columns}
        getKey={(r) => r.key}
        renderCard={(r) => (
          <Paper variant="outlined" sx={{ p: 1.5 }}>
            <ItemCell row={r} />
            <Box sx={{ my: 0.5 }}>
              <SourceCell row={r} />
            </Box>
            <StatusCell row={r} />
          </Paper>
        )}
      />

      <SectionHeading
        action={
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {canWrite && (
              <Button variant="outlined" size="small" onClick={onEditMapping} disabled={!onEditMapping}>
                Edit mapping
              </Button>
            )}
            {onOpenPhysical && (
              <Button variant="outlined" size="small" onClick={onOpenPhysical}>
                Open in Physical view
              </Button>
            )}
          </Box>
        }
      >
        Mapping YAML
      </SectionHeading>
      {mappingError && <ErrorBanner error={mappingError} />}
      {!mappingError && !mapping && (
        <Typography variant="body2" color="text.secondary">
          Loading the mapping...
        </Typography>
      )}
      {mapping && !mapping.mapping && (
        <Typography variant="body2" color="text.secondary">
          This concept has no mapping yet: nothing says where its records come from.
        </Typography>
      )}
      {yamlText && (
        <Box data-testid="mapping-yaml" sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
          <CodeMirror
            value={yamlText}
            maxHeight="360px"
            extensions={[yaml()]}
            theme={theme.palette.mode === 'dark' ? 'dark' : 'light'}
            readOnly
            editable={false}
            basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: false, highlightActiveLineGutter: false }}
          />
        </Box>
      )}
    </Box>
  );
}
