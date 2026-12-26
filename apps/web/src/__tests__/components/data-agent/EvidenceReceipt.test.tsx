import { describe, it, expect, afterEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { EvidenceReceipt } from '../../../components/data-agent/EvidenceReceipt';
import { setPreferredTimeZone } from '../../../ui';
import type { Evidence } from '../../../types';

const evidence: Evidence = {
  concepts: [], path: [], mappings: [], metrics: [], datasets: [], columns: [], joins: [], filters: [],
  timeWindow: null, grain: null, queries: [], checks: [], caveats: [], source: 'parsed_sql',
  verifiedQuery: { id: 'vq-1', question: 'Total revenue', verifiedBy: 'María López', verifiedAt: '2026-11-01T20:00:00Z' },
};

describe('EvidenceReceipt', () => {
  afterEach(() => setPreferredTimeZone(null));

  it('dates a verified query on the calendar of the profile zone', async () => {
    setPreferredTimeZone('Asia/Tokyo');
    const { container } = render(<EvidenceReceipt evidence={evidence} />);
    await userEvent.click(screen.getByRole('button', { name: /How this was answered/ }));
    expect(container).toHaveTextContent('Verified by María López on Nov 2, 2026');
    expect(screen.getByText('Nov 2, 2026')).toHaveAttribute('dateTime', '2026-11-01T20:00:00.000Z');
  });
});
