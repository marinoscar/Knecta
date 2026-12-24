import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../common/schemas/settings.schema';
import { compileDenyPatterns, namesInExpression, normalizeName } from './deny-patterns';

/** #738: the one function that tests a column name against the deny patterns. */
const deny = compileDenyPatterns(DEFAULT_VALUE_INDEX_DENY_PATTERNS);

describe('normalizeName', () => {
  it.each([
    ['E-Mail', 'e_mail'],
    ['Full Name', 'full_name'],
    ['full.name', 'full_name'],
    ['EMAIL', 'email'],
    ['Full  \t Name', 'full_name'],
    ['Full\u00a0Name', 'full_name'], // no-break space
    ['Full\u2003Name', 'full_name'], // em space
    ['E\u2011Mail', 'e_mail'], // non-breaking hyphen
    ['E\u2013Mail', 'e_mail'], // en dash
    ['E\u2212Mail', 'e_mail'], // minus sign
    ['E\u00adMail', 'e_mail'], // soft hyphen
    ['Full - Name', 'full_name'],
    ['Full_ Name', 'full_name'],
    ['full__name', 'full__name'], // underscores only: as written
    ['Año de Alta', 'año_de_alta'],
    ['State/Province', 'state/province'],
    ['', ''],
  ])('%j becomes %j', (name, expected) => expect(normalizeName(name)).toBe(expected));
});

describe('compileDenyPatterns: names', () => {
  it.each([
    'E-Mail', 'Full Name', 'full.name', 'EMAIL', 'e mail', 'First\u00a0Name', 'Customer - Name', 'Social Security No', 'National-ID',
    'Tax ID', 'API Key', 'Credit Card', 'Card.Number', 'Account Number', 'IP Address', 'ip-addr',
  ])('matches %j', (name) => expect(deny.name(name)).toBe(true));

  it.each([
    'email', 'customer_email', 'customerEMail2', 'phone', 'Mobile', 'ssn', 'passwd', 'api_key', 'Street', 'fullName', 'full_name', 'birth_date',
    'DOB', 'credit_card', 'iban', 'ip_addr', 'Home Address', 'Phone-Number',
  ])('still matches %j', (name) => expect(deny.name(name)).toBe(true));

  // Split words are not joined: the separator becomes `_`, it is never dropped
  it.each([
    'Order Status', 'Product Name', 'Store-Name', 'Company.Name', 'Name', 'Full Time', 'First Order', 'Last-Updated', 'Last Order Name', 'Name Suffix',
    'Direct Mail', 'Mail Stop', 'E-Commerce', 'Tax Rate', 'Tax-Paid', 'National Holiday', 'Credit Limit', 'Card Type', 'Account-Type', 'Ship Mode',
    'IP Version', 'Pass-Through', 'Pass Port', 'To Ken', 'S-S-N', 'Tele-Fon', 'net.sales', 'Region/Country', 'segment', 'customer_id', 'product_name', '-', ' ', '.',
  ])('does not match %j', (name) => expect(deny.name(name)).toBe(false));

  it('newly matches a name only where its spelling with `_` already matched', () => {
    for (const [name, spelling] of [['Voice Mail', 'voice_mail'], ['International Index', 'international_index'], ['Direct Mail', 'direct_mail']]) {
      expect(deny.name(name)).toBe(deny.name(spelling));
    }
  });

  it.each([
    ['^full name$', 'Full Name'],
    ['^E-Mail$', 'e-mail'],
    ['^hr\\.salary$', 'HR.Salary'],
    ['\\bpay\\b', 'Base Pay'],
    ['^grade\\s+level$', 'Grade  Level'],
    ['^[^_]+-code$', 'Badge-Code'],
  ])('a pattern written for the name as it is keeps working: %s', (pattern, name) => {
    expect(compileDenyPatterns([pattern]).name(name)).toBe(true);
  });

  it('an anchored pattern also takes the normalised spelling, and stays anchored', () => {
    const anchored = compileDenyPatterns(['^full_name$']);
    expect(anchored.name('Full-Name')).toBe(true);
    expect(anchored.name('Full Name Length')).toBe(false);
  });

  it('ignores an invalid pattern, and matches nothing without patterns or without a name', () => {
    expect(compileDenyPatterns(['(unclosed', 'e_?mail']).name('E-Mail')).toBe(true);
    for (const none of [[], null, undefined]) expect(compileDenyPatterns(none).name('E-Mail')).toBe(false);
    for (const name of ['', null, undefined]) expect(compileDenyPatterns(['']).name(name)).toBe(false);
  });
});

describe('compileDenyPatterns: expressions', () => {
  it.each(['email', 'UPPER("E-Mail")', "\"Full Name\" || ' x'", '`Full Name`', '[full.name]', "\"Cust's\" || \"E-Mail\" || 'x'", '"a""b" || "Tax ID"'])('matches %s', (sql) =>
    expect(deny.expression(sql)).toBe(true),
  );

  // Two names of an expression are not one name
  it.each(['customer.name', 'first - name', 'UPPER(customer.name)', '"customer"."name"', "status || 'Full Name'", 'amount'])('does not match %s', (sql) =>
    expect(deny.expression(sql)).toBe(false),
  );

  it('reads quoted names whole and word by word, and no text', () => {
    expect(namesInExpression(`upper(t."Full Name") || 'E-Mail' || año_1`)).toEqual(['upper', 't', 'Full Name', 'Full', 'Name', 'año_1']);
  });
});

it('no other file compiles the deny patterns', () => {
  const src = join(__dirname, '..', '..');
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return e.name === '__tests__' ? [] : files(path);
      return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
    });
  const compiling = files(src).filter((f) => {
    const text = readFileSync(f, 'utf8');
    return /deny_?patterns?/i.test(text) && /new RegExp\(\s*\w+\s*,\s*'i'\s*\)/.test(text);
  });
  // The settings schema only checks that a pattern is valid
  expect(compiling.map((f) => relative(src, f).split('\\').join('/')).sort()).toEqual(['common/schemas/settings.schema.ts', 'ontologies/value-index/deny-patterns.ts']);
});
