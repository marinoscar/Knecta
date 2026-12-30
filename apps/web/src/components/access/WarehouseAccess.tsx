/**
 * Editing a semantic model without access to a connection it reads (picture 11
 * of docs/ux/mocks/access-control): texts, names and reviews stay possible,
 * what asks the connection is disabled and says why. The page gives the model,
 * the actions on it ask here.
 */
import { Alert, Tooltip } from '@mui/material';
import { cloneElement, createContext, useContext, type ReactElement } from 'react';

import type { SemanticModelAccess, SemanticModelSource } from '../../types';
import { datasetNames, metricValues } from '../semantic-models/review/metricDocument';
import { findDataset } from '../semantic-models/review/datasetDocument';
import { sourceKeysOfDataset } from '../semantic-models/modelSources';

type MissingSource = NonNullable<SemanticModelAccess['missingSources']>[number];

export interface WarehouseAccess {
  /** A connection of the model is missing: what reads all of them, or adds to the model, is off. */
  blocked: boolean;
  /** Whether what asks about this dataset is off. One whose connection is not known counts as missing. */
  blocks: (dataset: unknown) => boolean;
  /** Why, for the tooltip of a disabled action. */
  reason: string;
}

const OPEN: WarehouseAccess = { blocked: false, blocks: () => false, reason: '' };
const Context = createContext<WarehouseAccess>(OPEN);

export const useWarehouseAccess = (): WarehouseAccess => useContext(Context);

const and = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
const unique = (names: string[]) => [...new Set(names)];
const connections = (missing: readonly MissingSource[]) => {
  const names = unique(missing.map((m) => `“${m.connectionName}”`));
  return { several: names.length > 1, text: `${names.length > 1 ? 'connections' : 'connection'} ${and(names)}` };
};

export function warehouseAccessOf(access: SemanticModelAccess | undefined, sources: readonly SemanticModelSource[] | undefined): WarehouseAccess {
  if (access?.canReadWarehouse !== false) return OPEN;
  const missing = access.missingSources ?? [];
  const keys = new Set(missing.map((m) => m.sourceKey));
  return {
    blocked: true,
    blocks: (dataset) => {
      const own = sourceKeysOfDataset(dataset, sources);
      return missing.length === 0 || own.length === 0 || own.some((key) => keys.has(key));
    },
    reason: missing.length === 0 ? 'Needs access to the connection of this semantic model' : `Needs access to the ${connections(missing).text}`,
  };
}

/** The same for an element of several datasets, by name: a relationship. No name counts as every one. */
export const blocksDatasets = (warehouse: WarehouseAccess, document: unknown, names: readonly string[]): boolean =>
  warehouse.blocked && (names.length === 0 || names.some((name) => warehouse.blocks(findDataset(document, name))));

/** The same for a metric: the datasets its formula names. */
export function blocksMetric(warehouse: WarehouseAccess, document: unknown, metric: Record<string, unknown> | null): boolean {
  if (!warehouse.blocked) return false;
  const words = new Set(metric ? metricValues(metric).expression.match(/[\w$]+/g) : []);
  return blocksDatasets(warehouse, document, datasetNames(document).filter((name) => words.has(name)));
}

export const WarehouseAccessProvider = Context.Provider;

interface WarehouseActionProps {
  /** Whether it is off; by default when any connection of the model is missing. */
  blocked?: boolean;
  /** Fills the row, as its button does. */
  fullWidth?: boolean;
  children: ReactElement;
}

/** A button of an action that asks the connection: it stays, disabled, and its tooltip says why. */
export function WarehouseAction({ blocked, fullWidth, children }: WarehouseActionProps) {
  const warehouse = useWarehouseAccess();
  if (!(blocked ?? warehouse.blocked)) return children;
  return (
    <Tooltip title={warehouse.reason} describeChild>
      {/* A disabled button fires no pointer events: the span has the tooltip */}
      <span style={{ display: fullWidth ? 'block' : 'inline-flex' }}>{cloneElement(children, { disabled: true })}</span>
    </Tooltip>
  );
}

/** What an editor without the connection can and cannot do, and whom to ask. */
export function WarehouseBanner({ access }: { access: SemanticModelAccess | undefined }) {
  const missing = access?.canReadWarehouse === false ? (access.missingSources ?? []) : [];
  if (missing.length === 0) return null;
  const { several, text } = connections(missing);
  const owners = unique(missing.flatMap((m) => m.ownerName ?? []));
  return (
    <Alert severity="info" sx={{ mb: 3 }}>
      You can edit names, descriptions and synonyms. Adding tables, testing queries and checks need access to the {text}. Ask{' '}
      {owners.length > 0 ? and(owners) : 'an administrator'} to share {several ? 'them' : 'it'} with you.
    </Alert>
  );
}
