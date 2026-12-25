/** #962: what the investigation is told about the period. */
import type { ContextPack } from '../../../../ontologies/grounding/grounding.types';
import {
  DATA_PERIOD_INVESTIGATE_NOTE,
  NO_PERIOD_INVESTIGATE_LINE,
  briefPeriodNote,
  buildInvestigatePrompt,
  type InvestigatePromptInput,
} from './investigate.prompt';

const SCOPE = 'May 2026 (2026-05-01 to 2026-05-31)';
const pack = { datasets: [], joins: { status: 'single' }, relationships: [], metrics: [], valueMatches: [], fieldValues: [], verifiedExamples: [], warnings: [] } as unknown as ContextPack;
const prompt = (brief: Partial<InvestigatePromptInput['brief']>) =>
  buildInvestigatePrompt({
    subQuestion: { text: 'Production per well', purpose: 'Answer' },
    brief: { interpretation: 'Wells by production', population: null, timeScope: null, ...brief },
    pack,
    databaseType: 'postgresql',
    limits: { toolCalls: 24, probes: 10 },
    today: '2026-12-25',
  });

describe('the investigation prompt and the period of the brief (#962)', () => {
  it('none: no period was named, add no date filter', () => {
    const text = prompt({ periodSource: 'none' });
    expect(text).toContain(NO_PERIOD_INVESTIGATE_LINE);
    expect(NO_PERIOD_INVESTIGATE_LINE).toContain('add no date filter, even when the sub-question names one');
    expect(text).not.toContain(DATA_PERIOD_INVESTIGATE_NOTE);
  });

  it('data: the month code read, to be used as written', () => {
    const text = prompt({ periodSource: 'data', timeScope: SCOPE });
    expect(text).toContain(`Time scope: ${SCOPE}\n${DATA_PERIOD_INVESTIGATE_NOTE}`);
    expect(text).not.toContain(NO_PERIOD_INVESTIGATE_LINE);
  });

  it('a stated period is the plain time scope', () => {
    const text = prompt({ timeScope: 'last quarter' });
    expect(text).toContain('Time scope: last quarter\n');
    expect(text).not.toContain(DATA_PERIOD_INVESTIGATE_NOTE);
    expect(text).not.toContain(NO_PERIOD_INVESTIGATE_LINE);
    expect(prompt({})).not.toContain('Time scope');
  });

  it('the pipeline note holds the same lines, and nothing for a stated period', () => {
    expect(briefPeriodNote({ periodSource: 'none', timeScope: null })).toBe(NO_PERIOD_INVESTIGATE_LINE);
    expect(briefPeriodNote({ periodSource: 'data', timeScope: SCOPE })).toBe(`Time scope: ${SCOPE}\n${DATA_PERIOD_INVESTIGATE_NOTE}`);
    expect(briefPeriodNote({ timeScope: 'last quarter' })).toBe('');
  });
});
