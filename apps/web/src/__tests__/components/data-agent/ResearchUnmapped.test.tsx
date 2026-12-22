/** Deep research refusals in words, and what "no data yet" is about (#508). */
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import type React from 'react';
import { render } from '../../utils/test-utils';
import { ChatMessage } from '../../../components/data-agent/ChatMessage';
import { ResearchBriefCard } from '../../../components/data-agent/ResearchBriefCard';
import {
  NO_DATA_YET_HELP,
  UNANSWERED_REASON_TEXT,
  hasUnmappedRefusal,
  ontologyBusinessViewPath,
  unansweredReasonCode,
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

describe('reason codes and free text', () => {
  it.each([
    'user mapping not found',
    'budget was fine',
    'verification: totals differ',
    'user: who is asking? no',
    'no_data_yet for this one',
    'refused by the warehouse',
    'error: budget',
    'no_data_yet : spaced colon',
  ])('never rewrites %j', (text) => {
    // "user: ..." is the exact code form, so it is the one entry that is a code.
    if (text.startsWith('user:')) {
      expect(unansweredReasonCode(text)).toBe('user');
      expect(unansweredReasonText(text)).toBe('the research was stopped at your request: who is asking? no');
      return;
    }
    expect(unansweredReasonCode(text)).toBeNull();
    expect(unansweredReasonText(text)).toBe(text);
  });

  it('gives the code for the whole reason and for "code: detail"', () => {
    expect(unansweredReasonCode('no_data_yet')).toBe('no_data_yet');
    expect(unansweredReasonCode('no_data_yet: detail')).toBe('no_data_yet');
    expect(unansweredReasonCode('some_new_code')).toBeNull();
    expect(unansweredReasonCode('constructor')).toBeNull();
    expect(unansweredReasonCode('')).toBeNull();
    expect(unansweredReasonCode(null)).toBeNull();
    expect(unansweredReasonCode(undefined)).toBeNull();
  });

  it.each(Object.keys(UNANSWERED_REASON_TEXT))('words the code %s', (code) => {
    const words = unansweredReasonText(code);
    expect(words).toBe(UNANSWERED_REASON_TEXT[code]);
    expect(words).not.toBe(code);
    expect(words).toContain(' ');
    // "budget" is also the plain English word its sentence is about.
    if (code !== 'budget') expect(words).not.toContain(code);
  });

  it.each([
    ['dependency_not_run', 'a sub-question it depends on was not run'],
    ['llm_timeout', 'the model took too long to answer'],
    ['clarification_not_available', 'it needs a clarification, which Deep research cannot ask for'],
    ['enough_evidence', 'the research had enough evidence without it'],
    ['refused', 'the research ended early'],
  ])('renders %s in words', (code, words) => {
    expect(unansweredReasonText(code)).toBe(words);
    expect(unansweredReasonText(`${code}: more`)).toBe(`${words}: more`);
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
