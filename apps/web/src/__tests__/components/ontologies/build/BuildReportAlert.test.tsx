/** #1345: a build that holds relationships back says so and links to them. */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { render, mockUser } from '../../../utils/test-utils';
import { ontologyBuild } from '../../../helpers/ontologyBuild';
import { BuildReportAlert } from '../../../../components/ontologies/build/BuildReportAlert';
import { heldBackText } from '../../../../components/ontologies/build/buildText';

const build = (heldBack: number) => ontologyBuild({ kind: 'rebuild', status: 'completed', report: { relationships: { heldBack } } as never });
const show = (heldBack: number, semanticModelId: string | null = 'sm-1') =>
  render(<BuildReportAlert build={build(heldBack)} semanticModelId={semanticModelId} onClose={vi.fn()} />, { wrapperOptions: { user: mockUser } });

describe('BuildReportAlert: held-back relationships (#1345)', () => {
  it('says how many are left out and links to the ones that need a look', () => {
    show(2);
    expect(screen.getByRole('alert')).toHaveTextContent(heldBackText(2));
    expect(screen.getByRole('link', { name: 'Open relationships' })).toHaveAttribute('href', '/semantic-models/sm-1/relationships?check=inconclusive');
  });

  it('has no link without the model, and no alert without anything to say', () => {
    show(1, null);
    expect(screen.getByRole('alert')).toHaveTextContent(heldBackText(1));
    expect(screen.queryByRole('link', { name: 'Open relationships' })).not.toBeInTheDocument();
  });

  it('shows nothing when none is held back', () => {
    show(0);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
