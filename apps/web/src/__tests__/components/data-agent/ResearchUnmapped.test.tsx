/** Deep research refusals in words, and what "no data yet" is about (#508). */
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import type React from 'react';
import { render } from '../../utils/test-utils';
import { ChatMessage } from '../../../components/data-agent/ChatMessage';
import { ResearchBriefCard } from '../../../components/data-agent/ResearchBriefCard';
import {
  NO_DATA_YET_HELP,
  hasUnmappedRefusal,
  ontologyBusinessViewPath,
  unansweredReasonText,
} from '../../../components/data-agent/researchView';
import type { DataChatMessage, ResearchUnanswered } from '../../../types';
import { brief, report, research, researchMessage } from '../../fixtures/researchMessage';

vi.mock('@mui/x-charts', () => ({
  BarChart: () => <div />,
  LineChart: () => <div />,
  PieChart: () => <div />,
  ScatterChart: () => <div />,
}));
vi.mock('react-syntax-highlighter', () => ({
  Prism: ({ children }: { children?: React.ReactNode }) => <pre>{children}</pre>,
}));
vi.mock('react-syntax-highlighter/dist/esm/styles/prism', () => ({ oneDark: {} }));
vi.mock('../../../components/data-agent/ChartPanel', () => ({ ChartPanel: () => <div /> }));

function messageWith(unanswered: ResearchUnanswered[]): DataChatMessage {
  return {
    ...researchMessage,
    metadata: { ...researchMessage.metadata, research: { ...research, report: { ...report, unanswered } } },
  };
}

describe('unansweredReasonText', () => {
  it('words a known code', () => {
    expect(unansweredReasonText('no_data_yet')).toBe('not mapped to data yet');
    expect(unansweredReasonText('maxQueries')).toBe('the query limit was reached');
  });

  it('keeps the detail of the "code: detail" form', () => {
    expect(unansweredReasonText('no_data_yet: Contract rate')).toBe('not mapped to data yet: Contract rate');
    expect(unansweredReasonText('  no_join_path:  orders and sites ')).toBe(
      'no declared relationship connects the data it needs: orders and sites',
    );
  });

  it('keeps an unknown code and plain words as they are', () => {
    expect(unansweredReasonText('some_new_code')).toBe('some_new_code');
    expect(unansweredReasonText('some_new_code: detail')).toBe('some_new_code: detail');
    expect(unansweredReasonText('The regional deltas do not add up')).toBe('The regional deltas do not add up');
    expect(unansweredReasonText('constructor')).toBe('constructor');
    expect(unansweredReasonText(undefined)).toBe('');
    expect(unansweredReasonText(null)).toBe('');
  });
});

describe('hasUnmappedRefusal and ontologyBusinessViewPath', () => {
  it('is true only when an item is no_data_yet, with or without a detail', () => {
    expect(hasUnmappedRefusal([])).toBe(false);
    expect(hasUnmappedRefusal([{ reason: 'no_join_path' }, { reason: 'The concept has no data mapped yet' }])).toBe(false);
    expect(hasUnmappedRefusal([{ reason: 'maxQueries' }, { reason: 'no_data_yet' }])).toBe(true);
    expect(hasUnmappedRefusal([{ reason: 'no_data_yet: Contract rate' }])).toBe(true);
  });

  it('points at the business view of the ontology, encoding the id', () => {
    expect(ontologyBusinessViewPath('ont-1')).toBe('/ontologies/ont-1?view=business');
    expect(ontologyBusinessViewPath('a b/c')).toBe('/ontologies/a%20b%2Fc?view=business');
  });
});

describe('Research report: unmapped concepts', () => {
  const unmapped = messageWith([{ what: 'Contract rate', reason: 'no_data_yet' }]);

  it('renders words, never the code, with the helper line', () => {
    render(<ChatMessage message={unmapped} />);
    const section = screen.getByTestId('report-unanswered');
    expect(section).toHaveTextContent('Contract rate: not mapped to data yet');
    expect(screen.getByTestId('research-report')).not.toHaveTextContent('no_data_yet');
    expect(within(section).getByTestId('report-unmapped-help')).toHaveTextContent(NO_DATA_YET_HELP);
    expect(screen.queryByRole('link', { name: 'Open the ontology' })).not.toBeInTheDocument();
  });

  it('links to the business view when the ontology is given', () => {
    render(<ChatMessage message={unmapped} ontologyId="ont-1" />);
    expect(within(screen.getByTestId('report-unmapped-help')).getByRole('link', { name: 'Open the ontology' })).toHaveAttribute(
      'href',
      '/ontologies/ont-1?view=business',
    );
  });

  it('has neither line nor link without a no_data_yet item', () => {
    render(<ChatMessage message={messageWith([{ what: 'Which contractors?', reason: 'no_join_path' }])} ontologyId="ont-1" />);
    expect(screen.getByTestId('report-unanswered')).toHaveTextContent('no declared relationship connects the data it needs');
    expect(screen.queryByTestId('report-unmapped-help')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open the ontology' })).not.toBeInTheDocument();
  });
});

describe('Research brief: No data yet', () => {
  it('explains the chips', () => {
    render(<ResearchBriefCard brief={brief} />);
    expect(screen.getByTestId('brief-no-data-help')).toHaveTextContent(NO_DATA_YET_HELP);
  });

  it('has no helper line when every concept has data', () => {
    render(<ResearchBriefCard brief={{ ...brief, noData: [] }} />);
    expect(screen.queryByTestId('brief-no-data')).not.toBeInTheDocument();
    expect(screen.queryByTestId('brief-no-data-help')).not.toBeInTheDocument();
  });
});
