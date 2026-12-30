/** The way back to a concept after its table was added (OSL.3). The flow that adds it is stood in for. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';

vi.mock('react-router-dom', async () => ({ ...(await vi.importActual<object>('react-router-dom')), useParams: () => ({ id: 'm' }) }));
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => true }) }));
vi.mock('../../components/semantic-models/authoring/dataset/AddDatasetFlow', () => ({
  AddDatasetFlow: ({ notice, onSaved, onClose }: { notice?: ReactNode; onSaved: (o: unknown) => void; onClose: () => void }) => (
    <div role="dialog" aria-label="Add table">
      {notice}
      <button type="button" onClick={() => onSaved({ stored: true, complete: true, message: 'Saved', element: { key: 'risk_assessments' } })}>
        Save
      </button>
      <button type="button" onClick={onClose}>
        Cancel
      </button>
    </div>
  ),
}));

import SemanticModelDetailPage from '../../pages/SemanticModelDetailPage';
import { ConfirmProvider } from '../../ui';
import { server } from '../mocks/server';
import { render } from '../utils/test-utils';

beforeEach(() => {
  server.use(
    http.get('*/api/semantic-models/m', () =>
      HttpResponse.json({ data: { id: 'm', name: 'Procurement', description: null, status: 'ready', model: { semantic_model: [] }, modelVersion: 1, tableCount: 0, fieldCount: 0, relationshipCount: 0, metricCount: 0, createdByUserId: 'u', createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T00:00:00.000Z', hasGenerationContext: false } }),
    ),
    http.get('*/api/ontologies/o-1', () => HttpResponse.json({ data: { id: 'o-1', name: 'Supplier management', semanticModelId: 'm' } })),
    http.get('*/api/ontologies/o-1/business/concepts/:name', () => HttpResponse.json({ data: { name: 'RiskAssessment', displayName: 'Risk assessment' } })),
  );
});

const page = () =>
  render(
    <ConfirmProvider>
      <SemanticModelDetailPage />
    </ConfirmProvider>,
    { wrapperOptions: { route: '/semantic-models/m?addDataset=1&forOntology=o-1&forConcept=RiskAssessment' } },
  );

describe('a table added for a concept', () => {
  it('offers the way back to the concept once it is saved', async () => {
    const user = userEvent.setup();
    page();
    await screen.findByText('You need this for the concept Risk assessment');
    expect(screen.queryByRole('link', { name: /Go back to/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('link', { name: 'Go back to Risk assessment' })).toHaveAttribute('href', '/ontologies/o-1/connect?concept=RiskAssessment');
  });

  it('offers nothing when nothing was saved', async () => {
    const user = userEvent.setup();
    page();
    await screen.findByText('You need this for the concept Risk assessment');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('link', { name: /Go back to/ })).not.toBeInTheDocument();
  });
});
