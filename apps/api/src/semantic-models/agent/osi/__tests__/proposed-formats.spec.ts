/** NF.6 (#1490): what code keeps of a number format a model proposes. Pure. */
import { statesCurrency } from '../currency-mentions';
import { acceptProposedFormat, FormatEvidence } from '../number-format-proposal';

const proposal = (kind: string, extra: Record<string, unknown> = {}) => ({
  kind,
  decimals: null,
  currency: null,
  percent_scale: null,
  unit: null,
  ...extra,
});
const evidence = (extra: Partial<FormatEvidence> = {}): FormatEvidence => ({ context: '', texts: ['value'], numeric: true, ...extra });

describe('acceptProposedFormat', () => {
  it('cleans a valid proposal to the stored shape', () => {
    expect(acceptProposedFormat(proposal('amount', { decimals: 2, currency: ' usd ', unit: 'kg', percent_scale: 'fraction' }), evidence({ context: 'Amounts in USD' }))).toEqual({
      kind: 'amount',
      decimals: 2,
      currency: 'USD',
    });
    expect(acceptProposedFormat(proposal('count', { decimals: 2, currency: 'USD' }), evidence())).toEqual({ kind: 'count' });
    expect(acceptProposedFormat(proposal('number', { decimals: 99 }), evidence())).toEqual({ kind: 'number', decimals: 10 });
    expect(acceptProposedFormat(proposal('number', { decimals: -3 }), evidence())).toEqual({ kind: 'number', decimals: 0 });
    expect(acceptProposedFormat(proposal('unit', { unit: ' kg ' }), evidence())).toEqual({ kind: 'unit', unit: 'kg' });
  });

  it('is null for nothing, an unreadable proposal or a column that is not numeric', () => {
    for (const bad of [null, undefined, 'year', {}, proposal('money'), proposal('amount', { decimals: '2' })]) {
      expect(acceptProposedFormat(bad, evidence())).toBeNull();
    }
    expect(acceptProposedFormat(proposal('number'), evidence({ numeric: false }))).toBeNull();
  });

  it.each([
    ['a unit without a unit', proposal('unit')],
    ['a unit of more than 20 characters', proposal('unit', { unit: 'x'.repeat(21) })],
    ['a unit of two lines', proposal('unit', { unit: 'k\ng' })],
    ['a percent without a scale', proposal('percent')],
    ['a currency that is no code', proposal('amount', { currency: 'dollars' })],
  ])('drops the whole proposal for %s', (_name, bad) => {
    expect(acceptProposedFormat(bad, evidence({ context: 'dollars' }))).toBeNull();
  });

  it('drops a year outside 1900-2100 and a fraction over 10', () => {
    expect(acceptProposedFormat(proposal('year'), evidence({ min: '1990', max: '2024' }))).toEqual({ kind: 'year' });
    expect(acceptProposedFormat(proposal('year'), evidence({ min: '1', max: '2024' }))).toBeNull();
    expect(acceptProposedFormat(proposal('year'), evidence({ min: '1990', max: '20240101' }))).toBeNull();
    const fraction = proposal('percent', { percent_scale: 'fraction' });
    expect(acceptProposedFormat(fraction, evidence({ min: '0', max: '1.2' }))).toEqual({ kind: 'percent', percent_scale: 'fraction' });
    expect(acceptProposedFormat(fraction, evidence({ min: '0', max: '55' }))).toBeNull();
    expect(acceptProposedFormat(fraction, evidence({ min: '-55', max: '1' }))).toBeNull();
    expect(acceptProposedFormat(proposal('percent', { percent_scale: 'percent' }), evidence({ max: '55' }))).not.toBeNull();
    // An unprofiled column contradicts nothing
    expect(acceptProposedFormat(proposal('year'), evidence({ min: null, max: null }))).toEqual({ kind: 'year' });
  });

  it('drops an unstated currency and keeps the rest', () => {
    const amount = proposal('amount', { decimals: 2, currency: 'USD' });
    expect(acceptProposedFormat(amount, evidence({ context: 'All amounts are in US dollars.' }))).toEqual({ kind: 'amount', decimals: 2, currency: 'USD' });
    expect(acceptProposedFormat(amount, evidence({ context: 'Amounts exclude tax.' }))).toEqual({ kind: 'amount', decimals: 2 });
    for (const texts of [['net_amount_usd'], ['netAmountUsd'], ['total', 'Order total in $']]) {
      expect(acceptProposedFormat(amount, evidence({ texts }))).toMatchObject({ currency: 'USD' });
    }
  });
});

describe('statesCurrency', () => {
  it.each([
    ['usd', 'USD'],
    ['Amounts are in U.S. dollars', 'USD'],
    ['Montos en dólares estadounidenses', 'USD'],
    ['Montos en dólares', 'USD'],
    ['price in $', 'USD'],
    ['Importes en euros', 'EUR'],
    ['Total (€)', 'EUR'],
    ['amounts in pounds sterling', 'GBP'],
    ['Prices in Mexican pesos', 'MXN'],
    ['cifras en pesos colombianos', 'COP'],
    ['cifras en pesos', 'MXN'],
    ['cifras en colones', 'CRC'],
    ['R$ 10,00', 'BRL'],
    ['S/ 25.00', 'PEN'],
    ['figures are XOF', 'XOF'],
    ['figures in TRY', 'TRY'],
  ])('reads %s as %s', (text, code) => {
    expect(statesCurrency(text, code)).toBe(true);
  });

  it.each([
    ['Amounts exclude tax', 'USD'],
    ['Canadian dollars', 'USD'],
    ['dólares canadienses', 'USD'],
    ['R$ 10', 'USD'],
    ['SELECT * FROM t WHERE a = $id AND b = ${x} $$', 'USD'],
    ['Mexican pesos', 'COP'],
    ['peso del paquete', 'MXN'],
    ['weight in pounds', 'GBP'],
    ['try the report', 'TRY'],
    ['the total', 'THE'],
    ['a real value', 'BRL'],
    ['dollars', 'EUR'],
  ])('does not read %s as %s', (text, code) => {
    expect(statesCurrency(text, code)).toBe(false);
  });
});
