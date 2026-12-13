import { normalizeText, questionTerms, rankLexical, scoreTerm, scoreTerms, stem, tokenize } from './lexical';

describe('lexical matching', () => {
  it('normalises snake_case, camelCase and punctuation', () => {
    expect(normalizeText('order_date')).toBe('order date');
    expect(normalizeText('OrderDate')).toBe('order date');
    expect(normalizeText('  Net-Revenue (USD) ')).toBe('net revenue usd');
  });

  it('stems simple plurals', () => {
    expect(stem('orders')).toBe('order');
    expect(stem('categories')).toBe('category');
    expect(stem('boxes')).toBe('box');
    expect(stem('class')).toBe('class');
    expect(stem('status')).toBe('status');
    expect(tokenize('Product_Categories')).toEqual(['product', 'category']);
  });

  it('matches a one-word term against a question token, case-insensitively', () => {
    const q = questionTerms('How many CUSTOMERS do we have?');
    expect(scoreTerm(q, 'customers')).toBe(2);
    expect(scoreTerm(q, 'Customer')).toBe(2);
    expect(scoreTerm(q, 'stores')).toBe(0);
  });

  it('scores a contiguous 2–3 word phrase above a single word', () => {
    const q = questionTerms('Average list price per product category');
    expect(scoreTerm(q, 'list_price')).toBe(4);
    expect(scoreTerm(q, 'product category')).toBe(4);
    expect(scoreTerm(q, 'average list price')).toBe(5);
  });

  it('gives a partial phrase match less, and nothing when only generic words match', () => {
    const q = questionTerms('Which region has the highest sales?');
    expect(scoreTerm(q, 'region_name')).toBe(0.5);
    expect(scoreTerm(questionTerms('show the customer name'), 'store_name')).toBe(0);
    expect(scoreTerm(questionTerms('show the customer id'), 'region_id')).toBe(0);
  });

  it('does not match stop words alone', () => {
    const q = questionTerms('what is the number of them');
    expect(scoreTerm(q, 'number')).toBe(0);
  });

  it('takes the best term and adds a tenth of the others', () => {
    const q = questionTerms('revenue by area');
    // 'revenue' (2) best; 'area' synonym also matches (2) → 2 + 0.2
    expect(scoreTerms(q, ['region', 'revenue', 'area'])).toBeCloseTo(2.2);
    expect(scoreTerms(q, ['region', 'REGION'])).toBe(0);
  });

  it('ranks only matching candidates, best first, ties by key', () => {
    const ranked = rankLexical('total order amount by state', [
      { key: 'orders.order_total', terms: ['order_total', 'order total'] },
      { key: 'states.state_name', terms: ['state_name', 'state'] },
      { key: 'stores.state_code', terms: ['state_code'] },
      { key: 'products.sku', terms: ['sku'] },
    ]);
    expect(ranked.map((r) => r.key)).toEqual(['states.state_name', 'orders.order_total', 'stores.state_code']);
    expect(ranked[0].score).toBeCloseTo(2.05);
    expect(ranked[1].score).toBe(0.5);
  });
});
