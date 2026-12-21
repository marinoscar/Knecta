// "Changes from factory" on the suite page (issue #251, docs/specs/BENCHMARKS.md §5):
// one row per element that differs from the shipped semantics, with the
// factory value and the value now. Empty: "As shipped".
import { Box, Paper, Stack, Typography } from '@mui/material';

import type { BenchmarkSuiteChange, BenchmarkSuiteChangeKind } from '../../../types/benchmarks';
import { ResponsiveList, StatusChip, type Column } from '../../../ui';

const KIND_LABEL: Record<BenchmarkSuiteChangeKind, string> = {
  model: 'Model',
  dataset: 'Dataset',
  field: 'Field',
  relationship: 'Relationship',
  metric: 'Metric',
  verified_example: 'Verified example',
};

/** Longest value shown in a cell; the rest is cut with "…". */
const MAX_VALUE = 240;

function kindLabel(kind: string): string {
  return KIND_LABEL[kind as BenchmarkSuiteChangeKind] ?? kind;
}

function clip(text: string): string {
  return text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE - 1)}…` : text;
}

function show(value: unknown): string {
  if (value === null || value === undefined) return 'none';
  if (typeof value === 'string') return `"${value}"`;
  if (Array.isArray(value) && value.length === 0) return 'none';
  return JSON.stringify(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The two cells of a change, as short text: a changed object shows only the
 * properties that differ ("Description: \"Ship date\""), an added element
 * reads "Not present" on the factory side, a removed one "Removed" now.
 */
export function describeChange(change: BenchmarkSuiteChange): { factory: string; current: string } {
  if (change.change === 'added') return { factory: 'Not present', current: clip(summary(change.current)) };
  if (change.change === 'removed') return { factory: clip(summary(change.factory)), current: 'Removed' };
  const { factory, current } = change;
  if (isObject(factory) && isObject(current)) {
    const keys = [...new Set([...Object.keys(factory), ...Object.keys(current)])].filter(
      (k) => JSON.stringify(factory[k] ?? null) !== JSON.stringify(current[k] ?? null),
    );
    if (keys.length > 0) {
      const side = (obj: Record<string, unknown>) => clip(keys.map((k) => `${propertyLabel(k)}: ${show(obj[k])}`).join('; '));
      return { factory: side(factory), current: side(current) };
    }
  }
  return { factory: clip(show(factory)), current: clip(show(current)) };
}

/** An added or removed element: its expression, SQL or description when it has one, else its JSON. */
function summary(value: unknown): string {
  if (isObject(value)) {
    for (const k of ['expression', 'sql', 'description']) {
      if (typeof value[k] === 'string' && value[k]) return String(value[k]);
    }
  }
  return show(value);
}

/** `ai_context` → "Ai context"; `description` → "Description". */
function propertyLabel(key: string): string {
  const words = key.replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function ChangeChip({ change }: { change: BenchmarkSuiteChange }) {
  const status = change.change === 'removed' ? 'failed' : change.change === 'added' ? 'ready' : 'partial';
  const label = change.change.charAt(0).toUpperCase() + change.change.slice(1);
  return <StatusChip status={status} label={label} />;
}

const VALUE_SX = { overflowWrap: 'anywhere', whiteSpace: 'normal' } as const;

export interface SuiteChangesTableProps {
  changes: readonly BenchmarkSuiteChange[];
}

export function SuiteChangesTable({ changes }: SuiteChangesTableProps) {
  if (changes.length === 0) {
    return (
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <StatusChip status="ready" label="As shipped" />
        <Typography variant="body2" color="text.secondary">
          Nothing differs from the factory settings.
        </Typography>
      </Stack>
    );
  }

  const columns: Column<BenchmarkSuiteChange>[] = [
    {
      key: 'name',
      header: 'Element',
      render: (c) => (
        <Typography variant="body2" sx={{ fontWeight: 500, ...VALUE_SX }}>
          {c.name}
        </Typography>
      ),
    },
    { key: 'kind', header: 'Kind', render: (c) => <Typography variant="body2">{kindLabel(c.kind)}</Typography>, width: 140 },
    { key: 'change', header: 'Change', render: (c) => <ChangeChip change={c} />, width: 120 },
    {
      key: 'factory',
      header: 'Factory',
      render: (c) => (
        <Typography variant="body2" color="text.secondary" sx={VALUE_SX}>
          {describeChange(c).factory}
        </Typography>
      ),
    },
    {
      key: 'current',
      header: 'Now',
      render: (c) => (
        <Typography variant="body2" sx={VALUE_SX}>
          {describeChange(c).current}
        </Typography>
      ),
    },
  ];

  const renderCard = (c: BenchmarkSuiteChange) => {
    const text = describeChange(c);
    return (
      <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
          <Typography variant="subtitle2" component="h3" sx={VALUE_SX}>
            {c.name}
          </Typography>
          <ChangeChip change={c} />
        </Stack>
        <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 2, rowGap: 0.75 }}>
          {(
            [
              ['Kind', kindLabel(c.kind)],
              ['Factory', text.factory],
              ['Now', text.current],
            ] as const
          ).map(([label, value]) => (
            <Box key={label} sx={{ display: 'contents' }}>
              <Typography component="dt" variant="body2" color="text.secondary">
                {label}
              </Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, ...VALUE_SX }}>
                {value}
              </Typography>
            </Box>
          ))}
        </Box>
      </Paper>
    );
  };

  return (
    <ResponsiveList
      items={changes}
      columns={columns}
      renderCard={renderCard}
      getKey={(c) => `${c.kind}:${c.name}:${c.change}`}
      aria-label="Changes from factory"
    />
  );
}
