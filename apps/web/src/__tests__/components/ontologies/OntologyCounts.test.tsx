import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { OntologyCounts, type OntologyCountsProps } from '../../../components/ontologies/OntologyCounts';

const model = { semanticModelId: 'm-1', semanticModel: { name: 'Ventas', status: 'ready' } };
const counts = { concepts: 12, relationships: 7, domains: 2, withoutData: 4, total: 9, withData: 5 };

const show = (props: Partial<OntologyCountsProps> = {}) =>
  render(
    <MemoryRouter>
      <OntologyCounts ontology={model} counts={counts} canReadModels {...props} />
    </MemoryRouter>,
  );

describe('OntologyCounts (#1508)', () => {
  it('says the concepts that can have data, those with data and where it comes from', () => {
    show();
    expect(screen.getByTestId('ontology-counts')).toHaveTextContent('9 concepts · 5 with data · Data from the semantic model Ventas');
    expect(screen.getByRole('link', { name: 'Ventas' })).toHaveAttribute('href', '/semantic-models/m-1');
  });

  it('neither names nor links a model that is hidden', () => {
    show({ ontology: { semanticModel: { hidden: true } } });
    expect(screen.getByTestId('ontology-counts')).toHaveTextContent('Data from the semantic model No access');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('neither names nor links a model for a person who cannot open semantic models', () => {
    show({ canReadModels: false });
    expect(screen.getByTestId('ontology-counts')).toHaveTextContent('Data from the semantic model No access');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('leaves the counts out while they are not known', () => {
    show({ counts: null });
    expect(screen.getByTestId('ontology-counts').textContent).toBe('Data from the semantic model Ventas');
  });

  it('says "concept" for one', () => {
    show({ counts: { ...counts, total: 1, withData: 0 } });
    expect(screen.getByTestId('ontology-counts')).toHaveTextContent('1 concept · 0 with data');
  });
});
