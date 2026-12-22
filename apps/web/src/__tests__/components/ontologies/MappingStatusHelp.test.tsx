/** What "No data yet" means, on the concept's status label and in the legend (#508). */
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

import { render } from '../../utils/test-utils';
import { MappingStatusLabel } from '../../../components/ontologies/business/ConceptDrawerParts';
import { BusinessGraph } from '../../../components/ontologies/business/BusinessGraph';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';

const HELP = 'No dataset is mapped to this concept';

describe('MappingStatusLabel help (#508)', () => {
  it('explains a concept with no data yet, on hover and as its description', async () => {
    const user = userEvent.setup();
    render(<MappingStatusLabel status="none" concept />);
    const label = screen.getByText('No data yet').closest('[data-status="none"]') as HTMLElement;
    expect(label).toHaveAccessibleDescription(HELP);
    expect(label).toHaveAttribute('tabindex', '0');

    await user.hover(label);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(HELP);
    expect(label).toHaveAccessibleDescription(HELP);
  });

  it.each([
    ['a status that is not the concept own', 'none', false],
    ['a mapped concept', 'mapped', true],
    ['a partly mapped concept', 'partial', true],
  ] as const)('adds no help for %s', (_case, status, concept) => {
    const { container } = render(<MappingStatusLabel status={status} concept={concept} />);
    const label = container.querySelector(`[data-status="${status}"]`) as HTMLElement;
    expect(label).not.toHaveAccessibleDescription();
    expect(label).not.toHaveAttribute('tabindex');
  });

  it('carries the help on the "No data yet" legend entry only', () => {
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" />);
    const legend = screen.getByLabelText('Legend');
    const entry = within(legend).getByText('No data yet').closest('li') as HTMLElement;
    expect(entry).toHaveAccessibleDescription(HELP);
    expect(entry).toHaveAttribute('tabindex', '0');

    const others = within(legend)
      .getAllByRole('listitem')
      .filter((li) => li !== entry);
    expect(others.length).toBeGreaterThan(0);
    others.forEach((li) => expect(li).not.toHaveAccessibleDescription());
  });

  // The help is a tooltip: a mouse or a finger has to be able to reach the entry.
  it('shows the legend help on hover or tap outside full screen', async () => {
    const user = userEvent.setup();
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" />);
    const entry = within(screen.getByLabelText('Legend')).getByText('No data yet').closest('li') as HTMLElement;

    await user.hover(entry);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(HELP);
  });
});
