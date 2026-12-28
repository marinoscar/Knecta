/**
 * The Data tab of the concept drawer (BO.10): where the concept comes from.
 * A summary line, the mapping and semantic model names, a table of business
 * item → source expression → status with the reason in words, and the
 * concept mapping as read-only YAML. Meaning first, data last: this is the
 * only tab that names tables. While nothing is mapped, one short block says
 * so in place of the table (#1256).
 */
import { useId, useMemo, type ReactNode } from 'react';
import { dump } from 'js-yaml';
import { Box, Button, Paper, Typography } from '@mui/material';
import type { ConceptDetail, ConceptMappingResponse, ConceptRelationshipView, MappingStatus, MappingStatusReason } from '../../../services/businessOntology';
import { ErrorBanner, ResponsiveList, YamlCodeEditor, type Column } from '../../../ui';
import { WaitsForData } from '../businessOnly';
import {
  attributeLabel,
  conceptLabel,
  dataSummaryText,
  identifiedBy,
  mappingSources,
  nothingMapped,
  nothingMappedText,
  reasonText,
  relationshipLabel,
  type ValueTypeInfo,
} from './conceptDetailModel';
import { Code, EditOnLargerScreen, MappingStatusLabel, SectionHeading, Wrap } from './ConceptDrawerParts';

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

/** The names of a group of attributes or relationships, side by side where there is room. */
function NameList({ heading, items }: { heading: string; items: Array<{ key: string; label: string; identifier: boolean; calculated: boolean }> }) {
  const id = useId();
  if (items.length === 0) return null;
  return (
    <Box sx={{ mt: 1.5 }}>
      <Typography id={id} component="h4" variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.25 }}>
        {heading}
      </Typography>
      <Box
        component="ul"
        role="list"
        aria-labelledby={id}
        sx={{ m: 0, p: 0, listStyle: 'none', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 220px), 1fr))', columnGap: 2, rowGap: 0.5 }}
      >
        {items.map((item) => (
          <Typography key={item.key} component="li" variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {item.label}
            {item.identifier && (
              <Box component="span" sx={{ color: 'text.secondary' }}>
                {' '}
                · identifier
              </Box>
            )}
            {item.calculated && (
              <>
                {' · '}
                <MappingStatusLabel status={null} calculated />
              </>
            )}
          </Typography>
        ))}
      </Box>
    </Box>
  );
}

/** In place of the table while nothing is mapped (#1256): the status and its reason once, then what waits for data. */
function NothingMapped({ detail, valueTypes }: { detail: ConceptDetail; valueTypes: Record<string, ValueTypeInfo> }) {
  const ids = identifiedBy(detail);
  const attributes = [...detail.attributes, ...detail.flags];
  const own = new Set([...attributes, ...detail.links].map((r) => r.name));
  // An identifier it inherits is in neither list.
  const inheritedIds = ids
    .filter((n) => !own.has(n))
    .map((n) => {
      const rel = detail.inherited.find((r) => r.name === n);
      return rel ? attributeLabel(rel, valueTypes) : n;
    });
  const item = (rel: ConceptRelationshipView, label: string) => ({ key: rel.key, label, identifier: ids.includes(rel.name), calculated: rel.calculated });
  return (
    <Paper variant="outlined" data-testid="nothing-mapped" sx={{ p: 2 }}>
      <MappingStatusLabel status="none" />
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
        {nothingMappedText(detail)}
        {inheritedIds.length > 0 && ` It is identified by ${inheritedIds.join(', ')}, which it inherits.`}
      </Typography>
      <NameList heading="Attributes" items={attributes.map((rel) => item(rel, attributeLabel(rel, valueTypes)))} />
      <NameList heading="Relationships" items={detail.links.map((rel) => item(rel, relationshipLabel(rel, detail)))} />
    </Paper>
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
  /** "Edit mapping" (BO.11); disabled until given. */
  onEditMapping?: () => void;
  onOpenPhysical?: () => void;
  /** The mapping editor, shown in place of the read-only YAML while editing (BO.11). */
  mappingEditor?: ReactNode;
  /** On a phone the mapping is read-only: "Edit on a larger screen" replaces "Edit mapping" (BO.15). */
  readOnlyOnPhone?: boolean;
  /** The ontology has no data connected: nothing to show or to map. */
  businessOnly?: boolean;
}

export function ConceptDataTab({
  detail,
  mapping,
  mappingError,
  valueTypes,
  mappingName,
  semanticModelName,
  canWrite,
  onEditMapping,
  onOpenPhysical,
  mappingEditor,
  readOnlyOnPhone = false,
  businessOnly = false,
}: ConceptDataTabProps) {
  const rows = useMemo(() => dataRows(detail, mapping, valueTypes), [detail, mapping, valueTypes]);
  const yamlText = useMemo(() => (mapping?.mapping ? dump(mapping.mapping, { noRefs: true, lineWidth: -1 }) : ''), [mapping]);
  const editing = !!mappingEditor;

  if (businessOnly) return <WaitsForData area="concept" />;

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
      {nothingMapped(rows) ? (
        <NothingMapped detail={detail} valueTypes={valueTypes} />
      ) : (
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
      )}

      <SectionHeading
        action={
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {canWrite && !editing && readOnlyOnPhone && <EditOnLargerScreen />}
            {canWrite && !editing && !readOnlyOnPhone && (
              <Button variant="outlined" size="small" onClick={onEditMapping} disabled={!onEditMapping || !mapping}>
                Edit mapping
              </Button>
            )}
            {onOpenPhysical && (
              <Button variant="outlined" size="small" onClick={onOpenPhysical} sx={{ minHeight: { xs: 44, sm: 'auto' } }}>
                Open in Physical view
              </Button>
            )}
          </Box>
        }
      >
        Mapping YAML
      </SectionHeading>
      {editing && mappingEditor}
      {!editing && mappingError && <ErrorBanner error={mappingError} />}
      {!editing && !mappingError && !mapping && (
        <Typography variant="body2" color="text.secondary">
          Loading the mapping...
        </Typography>
      )}
      {!editing && mapping && !mapping.mapping && (
        <Typography variant="body2" color="text.secondary">
          This concept has no mapping yet: nothing says where its records come from.
        </Typography>
      )}
      {!editing && yamlText && <YamlCodeEditor value={yamlText} maxHeight="360px" aria-label="Mapping YAML" data-testid="mapping-yaml" />}
    </Box>
  );
}
