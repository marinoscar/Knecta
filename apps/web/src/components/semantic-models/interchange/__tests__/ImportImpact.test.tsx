import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../../../__tests__/utils/test-utils';
import { affectLabel, ImportImpactNotice } from '../ImportImpact';
import type { ImpactConcept, ImportImpact } from '../../../../services/semanticModelInterchange';

const concept = (name: string, over: Partial<ImpactConcept> = {}): ImpactConcept => ({
  ontologyId: 'o-1',
  ontologyName: 'Supplier management',
  name,
  displayName: name,
  reason: 'table_removed',
  table: 'contracts',
  ...over,
});
const impactOf = (concepts: ImpactConcept[], hidden = 0): ImportImpact => ({
  concepts,
  verifiedQueries: 0,
  ontologiesToRebuild: [],
  hidden: { concepts: hidden, verifiedQueries: 0, ontologies: hidden ? 1 : 0 },
});

const box = () => screen.getByRole('region', { name: 'Concepts that lose their data' });

describe('ImportImpactNotice (#1512)', () => {
  it('says each concept with its reason and links to it', () => {
    const impact = impactOf([
      concept('Contract'),
      concept('Site', { reason: 'table_renamed', table: 'supplier_sites', renamedTo: 'vendor_sites' }),
      concept('Payment', { reason: 'field_removed', table: 'payments' }),
      concept('Invoice', { reason: 'field_renamed', table: 'invoices', renamedTo: 'total_amount' }),
    ]);
    render(<ImportImpactNotice impact={impact} />);
    expect(box()).toHaveTextContent('4 concepts lose their data in the ontology Supplier management. Their definitions stay.');
    expect(box()).toHaveTextContent('Its table contracts is removed. Questions about Contract can no longer be answered.');
    expect(box()).toHaveTextContent('Its table supplier_sites is renamed. Connect Site to vendor_sites after you rebuild the ontology.');
    expect(box()).toHaveTextContent('A field it uses in the table payments is removed.');
    expect(box()).toHaveTextContent('Connect Invoice to the field total_amount after you rebuild the ontology.');
    expect(box()).not.toHaveTextContent(/dataset/i);
    expect(within(box()).getByRole('link', { name: 'Site' })).toHaveAttribute('href', '/ontologies/o-1?concept=Site');
    expect(affectLabel(impact)).toBe('Import and affect 4 concepts');
  });

  it('shows nothing when no concept loses its data', () => {
    render(<ImportImpactNotice impact={impactOf([])} />);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(affectLabel(impactOf([]))).toBeNull();
    expect(affectLabel(undefined)).toBeNull();
  });

  it('counts the concepts that cannot be seen, and says so', () => {
    const impact = impactOf([concept('Contract')], 2);
    render(<ImportImpactNotice impact={impact} />);
    expect(box()).toHaveTextContent('3 concepts lose their data. Their definitions stay.');
    expect(box()).toHaveTextContent('and 2 concepts in ontologies you cannot see');
    expect(affectLabel(impact)).toBe('Import and affect 3 concepts');
  });

  it('says it when every concept is one that cannot be seen', () => {
    render(<ImportImpactNotice impact={impactOf([], 1)} />);
    expect(box()).toHaveTextContent('1 concept loses its data in ontologies you cannot see. Its definition stays.');
    expect(box()).not.toHaveTextContent('and 1');
  });

  it('shows five of a long list, then the rest, and names the ontology of each when there are several', async () => {
    const impact = impactOf(Array.from({ length: 7 }, (_, i) => concept(`C${i}`, i === 6 ? { ontologyId: 'o-2', ontologyName: 'Finance' } : {})));
    render(<ImportImpactNotice impact={impact} />);
    expect(box()).toHaveTextContent('7 concepts lose their data in 2 ontologies.');
    expect(within(box()).getAllByRole('listitem')).toHaveLength(5);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show 2 more concepts' }));
    expect(within(box()).getAllByRole('listitem')).toHaveLength(7);
    expect(box()).toHaveTextContent('Finance');
  });

  it('does not give a total the API did not count', () => {
    const impact = impactOf(Array.from({ length: 200 }, (_, i) => concept(`C${i}`)));
    expect(affectLabel(impact)).toBe('Import and affect 200 or more concepts');
  });
});
