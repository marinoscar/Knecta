import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { modelHistoryPaths } from '../../../components/history';
import { RestoredNotice } from '../../../components/history/RestoredNotice';
import { impact } from '../../helpers/historyRestore';
import { render } from '../../utils/test-utils';

describe('RestoredNotice', () => {
  it('says how to take a restored concept out again, and which relationship has no link to data', () => {
    render(
      <RestoredNotice
        outcome={{
          layer: 'business',
          subjectId: 'o-1',
          element: { lineageId: 'l-customer', kind: 'concept', key: 'Customer' },
          version: 49,
          undo: false,
          impact: impact({ check: null, warnings: [{ code: 'LINK_MAPPING_NOT_RESTORED', message: '', details: { relationship: 'Order.placed_by' } }] }),
        }}
        paths={modelHistoryPaths('m-1')}
        canWriteOntologies
        onUndo={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const notice = screen.getByRole('region', { name: 'Restored' });
    expect(notice).toHaveTextContent('Concept Customer restored as version 49');
    expect(notice).toHaveTextContent('To take it out again, restore the whole business ontology to version 48, on the page of that version.');
    expect(notice).toHaveTextContent('The relationship Order.placed_by came back without its link to data. Add the link in the mapping of Order.');
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });
});
