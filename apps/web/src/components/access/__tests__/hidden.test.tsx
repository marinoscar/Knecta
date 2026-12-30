/** What a person is told about items they have no access to: counts, never names. */
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { impact } from '../../../__tests__/helpers/historyRestore';
import { render } from '../../../__tests__/utils/test-utils';
import { ApiError } from '../../../services/http';
import { ConnectionInUseDialog, connectionInUseDetails } from '../../connections/ConnectionInUseDialog';
import { impactTouches } from '../../history/restoreText';
import { HiddenOutOfDate } from '../../ontologies/build/OutOfDateOntologyNotice';
import { SemanticModelInUseDialog, semanticModelInUseDetails } from '../../semantic-models/SemanticModelInUseDialog';
import { hiddenText } from '../HiddenCount';

const FINANCE = { id: 'o-1', name: 'Finance' };
const model = (ontologies: (typeof FINANCE)[], hidden: number) =>
  render(<SemanticModelInUseDialog open modelName="Sales" ontologies={ontologies} hidden={hidden} canOpenOntologies onClose={vi.fn()} />);
const connection = (semanticModels: (typeof FINANCE)[], hidden: number) =>
  render(<ConnectionInUseDialog open connectionName="Warehouse" semanticModels={semanticModels} hidden={hidden} canOpenModels onClose={vi.fn()} />);

describe('items the reader cannot see', () => {
  it('words the count', () => {
    expect([hiddenText(undefined, 1), hiddenText(0, 1), hiddenText(2, 1), hiddenText(1, 0)]).toEqual(['', '', 'and 2 more you cannot see', '1 you cannot see']);
  });

  it('a semantic model in use: some ontologies named, the rest counted', () => {
    model([FINANCE], 2);
    expect(screen.getByRole('dialog')).toHaveTextContent('used by 3 ontologies. Delete them first.');
    expect(screen.getByRole('link', { name: 'Finance' })).toBeInTheDocument();
    expect(screen.getByText('and 2 more you cannot see')).toBeInTheDocument();
  });

  it('a semantic model in use only by ontologies that are not visible does not say "try again"', () => {
    model([], 1);
    expect(screen.getByRole('dialog')).toHaveTextContent('used by 1 ontology. You cannot see it. Ask an administrator who owns it.');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('Try again');
  });

  it('a connection in use: the same', () => {
    const { unmount } = connection([{ id: 'm-1', name: 'Sales' }], 1);
    expect(screen.getByRole('dialog')).toHaveTextContent('2 semantic models use “Warehouse”. Delete them first');
    expect(screen.getByText('and 1 more you cannot see')).toBeInTheDocument();
    unmount();
    connection([], 2);
    expect(screen.getByRole('dialog')).toHaveTextContent('2 semantic models use “Warehouse”. You cannot see them.');
  });

  it('reads the counts of a refusal', () => {
    expect(semanticModelInUseDetails(new ApiError('In use', 409, 'SEMANTIC_MODEL_IN_USE', { ontologies: [], hidden: 3 }))).toEqual({ ontologies: [], hidden: 3 });
    expect(connectionInUseDetails(new ApiError('In use', 409, 'CONNECTION_IN_USE', { semanticModels: [], hidden: 3 }))).toEqual({ semanticModels: [], activeRuns: 0, hidden: 3 });
  });

  it('ontologies out of date after a change', () => {
    const { container, unmount } = render(<HiddenOutOfDate count={0} waitingFor="the change" />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    render(<HiddenOutOfDate count={2} waitingFor="the change" />);
    expect(screen.getByRole('alert')).toHaveTextContent('2 ontologies you cannot see are out of date too. The Data Agent does not use the change there until their owners rebuild them.');
  });

  it('what a restore touches', () => {
    const touches = (hidden: Parameters<typeof impactTouches>[0]['hidden']) => impactTouches(impact({ hidden }), { layer: 'model', kind: 'metric', version: 3 } as Parameters<typeof impactTouches>[1]);
    const rows = touches({ verifiedQueries: 1, concepts: 0, ontologiesOutOfDate: 2 });
    expect(rows.find((r) => r.key === 'hidden')?.text).toMatch(/1 verified query and 2 ontologies that need a rebuild.*not shared with you/);
    expect(touches({ verifiedQueries: 0, concepts: 0, ontologiesOutOfDate: 0 }).some((r) => r.key === 'hidden')).toBe(false);
  });
});
