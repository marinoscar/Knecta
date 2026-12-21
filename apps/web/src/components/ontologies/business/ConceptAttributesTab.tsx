/**
 * The Attributes tab of the concept drawer (BO.10): every attribute and flag
 * of the concept through `ResponsiveList` (a table on a desktop, cards on a
 * phone): its name and identifier, the kind of value in words, the sentence
 * it reads as and how many there are of it.
 */
import { Box, Paper, Typography } from '@mui/material';
import { ListAltOutlined as AttributesIcon } from '@mui/icons-material';
import type { ConceptDetail, ConceptRelationshipView } from '../../../services/businessOntology';
import { EmptyState, ResponsiveList, type Column } from '../../../ui';
import { fillSentence } from './businessGraphModel';
import { attributeLabel, conceptLabel, howMany, kindOfValue, type ValueTypeInfo } from './conceptDetailModel';
import { Code, MappingStatusLabel, Wrap } from './ConceptDrawerParts';

interface AttributeRow {
  rel: ConceptRelationshipView;
  label: string;
  kind: string;
  readsAs: string;
  many: string;
}

export function attributeRows(detail: ConceptDetail, valueTypes: Record<string, ValueTypeInfo>): AttributeRow[] {
  const self = conceptLabel(detail);
  const display = (name: string) => (name === detail.name ? self : valueTypes[name]?.displayName || name);
  return [...detail.attributes, ...detail.flags].map((rel) => ({
    rel,
    label: attributeLabel(rel, valueTypes),
    kind: kindOfValue(rel, valueTypes),
    readsAs: rel.verbalizes[0] ? fillSentence(rel.verbalizes[0], display) : '',
    many: howMany(rel.multiplicity, self, rel.kind),
  }));
}

function NameCell({ row }: { row: AttributeRow }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
        {row.label}
      </Typography>
      <Typography variant="caption" color="text.secondary" component="div">
        <Code>{row.rel.name}</Code>
      </Typography>
    </Box>
  );
}

const columns: Column<AttributeRow>[] = [
  { key: 'attribute', header: 'Attribute', width: '28%', render: (r) => <Wrap><NameCell row={r} /></Wrap> },
  { key: 'kind', header: 'Kind of value', width: '22%', render: (r) => <Wrap>{r.kind}</Wrap> },
  {
    key: 'reads',
    header: 'Reads as',
    grow: true,
    width: '34%',
    render: (r) => (
      <Wrap>
        <Typography variant="body2" sx={{ fontStyle: 'italic' }}>
          {r.readsAs || '—'}
        </Typography>
      </Wrap>
    ),
  },
  { key: 'many', header: 'How many', width: '16%', render: (r) => <Wrap>{r.many}</Wrap> },
];

export interface AttributesTableProps {
  detail: ConceptDetail;
  valueTypes: Record<string, ValueTypeInfo>;
  /** Show only the first rows (Overview). */
  limit?: number;
  /** Add the data status column (Attributes tab). */
  withStatus?: boolean;
}

export function AttributesTable({ detail, valueTypes, limit, withStatus }: AttributesTableProps) {
  const rows = attributeRows(detail, valueTypes);
  const shown = limit === undefined ? rows : rows.slice(0, limit);
  const cols: Column<AttributeRow>[] = withStatus
    ? [...columns, { key: 'data', header: 'Data', width: '16%', render: (r) => <MappingStatusLabel status={r.rel.status} calculated={r.rel.calculated} /> }]
    : columns;
  return (
    <ResponsiveList
      aria-label="Attributes"
      items={shown}
      columns={cols}
      getKey={(r) => r.rel.key}
      renderCard={(r) => (
        <Paper variant="outlined" sx={{ p: 1.5 }}>
          <NameCell row={r} />
          <Typography variant="body2" sx={{ mt: 0.5 }}>
            {r.kind} · {r.many}
          </Typography>
          {r.readsAs && (
            <Typography variant="body2" color="text.secondary" sx={{ fontStyle: 'italic', overflowWrap: 'anywhere' }}>
              {r.readsAs}
            </Typography>
          )}
          {withStatus && (
            <Box sx={{ mt: 0.5 }}>
              <MappingStatusLabel status={r.rel.status} calculated={r.rel.calculated} />
            </Box>
          )}
        </Paper>
      )}
    />
  );
}

export function ConceptAttributesTab({ detail, valueTypes }: { detail: ConceptDetail; valueTypes: Record<string, ValueTypeInfo> }) {
  if (detail.attributes.length + detail.flags.length === 0) {
    return <EmptyState Icon={AttributesIcon} title="No attributes" body="Nothing is recorded about this concept yet." />;
  }
  return <AttributesTable detail={detail} valueTypes={valueTypes} withStatus />;
}
