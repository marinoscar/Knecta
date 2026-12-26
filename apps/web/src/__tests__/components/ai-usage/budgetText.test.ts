import { describe, it, expect } from 'vitest';
import { resetText } from '../../../components/ai-usage/budgetText';

const RESET = '2026-12-26T00:00:00.000Z';

describe('resetText', () => {
  it.each([
    ['a zone behind UTC', RESET, 'America/Mexico_City', '12:00 AM UTC (18:00 for you)'],
    ['a half-hour zone', RESET, 'Asia/Kolkata', '12:00 AM UTC (05:30 for you)'],
    ['UTC', RESET, 'UTC', '12:00 AM UTC'],
    ['a zone at offset 0 that day', RESET, 'Europe/London', '12:00 AM UTC'],
    ['no readable reset time', 'soon', 'America/Mexico_City', '12:00 AM UTC'],
  ])('%s', (_case, resetsAt, zone, text) => {
    expect(resetText(resetsAt, zone)).toBe(text);
  });
});
