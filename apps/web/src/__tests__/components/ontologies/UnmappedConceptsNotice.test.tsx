/**
 * "N concepts are not mapped to data" (#508): the notice, its repair action
 * (`map_unmapped`), the report of a run and a failed run.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  mapUnmappedConcepts: vi.fn(),
}));

import { render } from '../../utils/test-utils';
import {
  CHOOSE_DATA_ACTION,
  MAP_UNMAPPED_ACTION,
  MAP_UNMAPPED_NOTE,
  UNMAPPED_NOTICE_BODY,
  UnmappedConceptsNotice,
  mapUnmappedSentence,
  mapUnmappedSeverity,
  unmappedNoticeTitle,
} from '../../../components/ontologies/business/UnmappedConceptsNotice';
import { mapUnmappedConcepts } from '../../../services/businessOntology';
import type { MapUnmappedResult } from '../../../services/businessOntology';

const mapUnmapped = vi.mocked(mapUnmappedConcepts);

function result(mapped: number, skipped: number): MapUnmappedResult {
  return {
    mode: 'map_unmapped',
    mapped: Array.from({ length: mapped }, (_, i) => ({ concept: `C${i}`, dataset: `d${i}`, keySource: 'primary_key' as const })),
    skipped: Array.from({ length: skipped }, (_, i) => ({ concept: `S${i}`, reason: 'no_matching_dataset' as const })),
    layerVersion: 5,
  };
}

const actionButton = () => screen.getByRole('button', { name: MAP_UNMAPPED_ACTION });
const queryAction = () => screen.queryByRole('button', { name: MAP_UNMAPPED_ACTION });

const WHY = "the semantic model has no matching dataset, or the concept's relationships have changed.";

describe('unmapped concept texts', () => {
  it('words the title in the singular and the plural', () => {
    expect(unmappedNoticeTitle(1)).toBe('1 concept is not mapped to data');
    expect(unmappedNoticeTitle(14)).toBe('14 concepts are not mapped to data');
    expect(unmappedNoticeTitle(1234)).toBe('1,234 concepts are not mapped to data');
  });

  it('reports all mapped as a success', () => {
    expect(mapUnmappedSentence(result(1, 0))).toBe('Mapped 1 concept.');
    expect(mapUnmappedSentence(result(12, 0))).toBe('Mapped 12 concepts.');
    expect(mapUnmappedSeverity(result(12, 0))).toBe('success');
  });

  it('reports some skipped as a warning, with the way to finish', () => {
    expect(mapUnmappedSentence(result(12, 2))).toBe(
      `Mapped 12 concepts. 2 could not be mapped: ${WHY} Map them in the Data tab of the concept.`,
    );
    expect(mapUnmappedSentence(result(2, 1))).toBe(
      `Mapped 2 concepts. 1 could not be mapped: ${WHY} Map it in the Data tab of the concept.`,
    );
    expect(mapUnmappedSeverity(result(12, 2))).toBe('warning');
  });

  it('reports nothing mapped as information', () => {
    expect(mapUnmappedSentence(result(0, 3))).toBe(
      `No concept was mapped. 3 could not be mapped: ${WHY} Map them in the Data tab of the concept.`,
    );
    expect(mapUnmappedSentence(result(0, 0))).toBe('Nothing was mapped: no concept without a mapping was found.');
    expect(mapUnmappedSeverity(result(0, 3))).toBe('info');
    expect(mapUnmappedSeverity(result(0, 0))).toBe('info');
  });
});

describe('UnmappedConceptsNotice', () => {
  beforeEach(() => {
    mapUnmapped.mockReset();
  });

  it.each([0, -1])('renders nothing for %i unmapped concepts', (unmapped) => {
    render(<UnmappedConceptsNotice ontologyId="o1" unmapped={unmapped} />);
    expect(screen.queryByTestId('unmapped-concepts-notice')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(queryAction()).not.toBeInTheDocument();
  });

  it.each([
    [1, '1 concept is not mapped to data'],
    [7, '7 concepts are not mapped to data'],
  ])('shows the title, body and action for %i', (unmapped, title) => {
    render(<UnmappedConceptsNotice ontologyId="o1" unmapped={unmapped} />);
    const notice = screen.getByTestId('unmapped-concepts-notice');
    expect(within(notice).getByText(title)).toBeInTheDocument();
    expect(within(notice).getByText(UNMAPPED_NOTICE_BODY)).toBeInTheDocument();
    expect(actionButton()).toBeEnabled();
    expect(mapUnmapped).not.toHaveBeenCalled();
  });

  it('leads to the matching screen first, and says what mapping all at once does', async () => {
    mapUnmapped.mockResolvedValue(result(2, 0));
    const user = userEvent.setup();
    render(<UnmappedConceptsNotice ontologyId="o1" unmapped={2} canConnect />);
    expect(screen.getByRole('link', { name: CHOOSE_DATA_ACTION })).toHaveAttribute('href', '/ontologies/o1/connect');
    expect(screen.getByTestId('unmapped-concepts-notice')).toHaveTextContent(MAP_UNMAPPED_NOTE);
    await user.click(actionButton());
    expect(await screen.findByTestId('map-unmapped-result')).toHaveTextContent('Mapped 2 concepts.');
  });

  it('is as before without the permission to read semantic models', () => {
    render(<UnmappedConceptsNotice ontologyId="o1" unmapped={2} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByText(/by name/)).not.toBeInTheDocument();
  });

  it('is busy while the run is going and cannot be started twice', async () => {
    let finish!: (r: MapUnmappedResult) => void;
    mapUnmapped.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    render(<UnmappedConceptsNotice ontologyId="o1" unmapped={2} />);
    await user.click(actionButton());

    const busy = screen.getByRole('button', { name: 'Mapping...' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(mapUnmapped).toHaveBeenCalledTimes(1);
    expect(mapUnmapped).toHaveBeenCalledWith('o1');

    finish(result(2, 0));
    expect(await screen.findByTestId('map-unmapped-result')).toHaveTextContent('Mapped 2 concepts.');
  });

  it.each([
    ['all mapped', result(3, 0), 'MuiAlert-standardSuccess'],
    ['some skipped', result(2, 1), 'MuiAlert-standardWarning'],
  ])('reports %s and tells the host once', async (_case, outcome, severityClass) => {
    mapUnmapped.mockResolvedValue(outcome);
    const onMapped = vi.fn();
    const user = userEvent.setup();
    render(<UnmappedConceptsNotice ontologyId="o1" unmapped={3} onMapped={onMapped} />);
    await user.click(actionButton());

    const report = await screen.findByTestId('map-unmapped-result');
    expect(report).toHaveTextContent(mapUnmappedSentence(outcome));
    expect(report).toHaveClass(severityClass);
    expect(report).toHaveAttribute('role', 'status');
    expect(onMapped).toHaveBeenCalledTimes(1);
    expect(onMapped).toHaveBeenCalledWith(outcome);
  });

  it('reports nothing mapped without telling the host', async () => {
    mapUnmapped.mockResolvedValue(result(0, 2));
    const onMapped = vi.fn();
    const user = userEvent.setup();
    render(<UnmappedConceptsNotice ontologyId="o1" unmapped={2} onMapped={onMapped} />);
    await user.click(actionButton());

    const report = await screen.findByTestId('map-unmapped-result');
    expect(report).toHaveTextContent('No concept was mapped. 2 could not be mapped');
    expect(report).toHaveClass('MuiAlert-standardInfo');
    expect(onMapped).not.toHaveBeenCalled();
  });

  it('does not offer the action again after a run, also once the report is closed', async () => {
    mapUnmapped.mockResolvedValue(result(1, 1));
    const user = userEvent.setup();
    render(<UnmappedConceptsNotice ontologyId="o1" unmapped={2} />);
    await user.click(actionButton());
    await screen.findByTestId('map-unmapped-result');
    expect(queryAction()).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('map-unmapped-result')).not.toBeInTheDocument());
    expect(screen.queryByTestId('unmapped-concepts-notice')).not.toBeInTheDocument();
    expect(queryAction()).not.toBeInTheDocument();
  });

  it('shows a failed run with Retry, and Retry calls again', async () => {
    mapUnmapped.mockRejectedValueOnce(new Error('The layer changed')).mockResolvedValueOnce(result(2, 0));
    const onMapped = vi.fn();
    const user = userEvent.setup();
    render(<UnmappedConceptsNotice ontologyId="o1" unmapped={2} onMapped={onMapped} />);
    await user.click(actionButton());

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('The layer changed');
    expect(actionButton()).toBeEnabled();
    expect(onMapped).not.toHaveBeenCalled();

    await user.click(within(banner).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('map-unmapped-result')).toHaveTextContent('Mapped 2 concepts.');
    expect(screen.queryByRole('alert', { name: /The layer changed/ })).not.toBeInTheDocument();
    expect(screen.queryByText('The layer changed')).not.toBeInTheDocument();
    expect(mapUnmapped).toHaveBeenCalledTimes(2);
    expect(mapUnmapped).toHaveBeenLastCalledWith('o1');
    expect(onMapped).toHaveBeenCalledTimes(1);
  });

  it('words a failure that carries no message', async () => {
    mapUnmapped.mockRejectedValue('boom');
    const user = userEvent.setup();
    render(<UnmappedConceptsNotice ontologyId="o1" unmapped={1} />);
    await user.click(actionButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('The concepts could not be mapped');
  });
});
