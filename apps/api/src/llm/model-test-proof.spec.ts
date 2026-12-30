import { randomBytes } from 'crypto';
import { ModelTestProof, TEST_TOKEN_TTL_MS, withoutEmptySteps, type TestSubject } from './model-test-proof';

const passed = { status: 'passed' };
const CHECKS = { connection: passed, structuredOutput: passed, toolCalling: passed };

describe('ModelTestProof (#1390)', () => {
  const secret = randomBytes(32);
  const proof = new ModelTestProof(secret);
  const subject: TestSubject = {
    providerId: 'p1',
    config: { apiKey: 'sk-secret-value', endpoint: 'https://llm.example.com', headers: { a: '1', b: '2' } },
    model: 'model-a',
    steps: { sql: { model: 'model-b', temperature: 0 } },
  };
  const now = 1_800_000_000_000;

  /** Each thing a test is bound to, changed. */
  const others: Array<[string, TestSubject]> = [
    ['provider', { ...subject, providerId: 'p2' }],
    ['key', { ...subject, config: { ...subject.config, apiKey: 'sk-other' } }],
    ['address', { ...subject, config: { ...subject.config, endpoint: 'https://other.example.com' } }],
    ['header', { ...subject, config: { ...subject.config, headers: { a: '1', b: '3' } } }],
    ['model', { ...subject, model: 'model-c' }],
    ['steps', { ...subject, steps: { sql: { model: 'model-b', temperature: 0.1 } } }],
    ['no steps', { ...subject, steps: null }],
  ];

  it('accepts a token for the same subject, for 15 minutes', () => {
    const token = proof.issueToken(subject, now);
    expect(proof.verifyToken(token, subject, now + TEST_TOKEN_TTL_MS - 1)).toBe(true);
    expect(proof.verifyToken(token, subject, now + TEST_TOKEN_TTL_MS)).toBe(false);
    expect(new ModelTestProof(secret).verifyToken(token, subject, now)).toBe(true);
    expect(new ModelTestProof(randomBytes(32)).verifyToken(token, subject, now)).toBe(false);
  });

  it.each(others)('refuses a token and a stored test after another %s', (_what, other) => {
    expect(proof.verifyToken(proof.issueToken(subject, now), other, now)).toBe(false);
    const stored = { lastTestChecks: CHECKS, testedFor: proof.hashOf(subject) };
    expect(proof.holds(stored, subject)).toBe(true);
    expect(proof.holds(stored, other)).toBe(false);
  });

  it('refuses a token with a later expiry, or none at all', () => {
    const [expiry, signature] = proof.issueToken(subject, now).split('.');
    const forged = [`${Number(expiry) + 60_000}.${signature}`, `${expiry}.${'A'.repeat(43)}`, signature, `${expiry}.`, '', `${expiry}.${signature}x`, `${expiry}.${proof.hashOf(subject)}`];
    for (const token of forged) expect(proof.verifyToken(token, subject, now)).toBe(false);
  });

  it('holds nothing of the subject in the token or the hash', () => {
    const token = proof.issueToken(subject, now);
    const readable = token.split('.').map((part) => part + Buffer.from(part, 'base64url').toString('latin1')).join(' ');
    for (const text of [readable, proof.hashOf(subject)]) expect(text).not.toMatch(/sk-secret|example\.com|model-a|p1\b/);
  });

  it('does not depend on the order of keys, nor on empty step entries', () => {
    const { apiKey, endpoint } = subject.config;
    const same: TestSubject = {
      ...subject,
      config: { headers: { b: '2', a: '1' }, endpoint, apiKey },
      steps: { chart: {}, router: { model: '' }, sql: { temperature: 0, model: 'model-b' } },
    };
    expect(proof.hashOf(same)).toBe(proof.hashOf(subject));
    expect(proof.hashOf({ ...subject, steps: null })).toBe(proof.hashOf({ ...subject, steps: { sql: {} } }));
    expect(withoutEmptySteps({ sql: { model: '' }, chart: { temperature: 0 } })).toEqual({ chart: { temperature: 0 } });
  });

  it.each([
    ['never tested', { lastTestChecks: null, testedFor: null }],
    ['tested before models were registered', { lastTestChecks: CHECKS, testedFor: null }],
    ['one check failed', { lastTestChecks: { ...CHECKS, toolCalling: { status: 'failed' } }, testedFor: 'same' }],
    ['one check skipped', { lastTestChecks: { ...CHECKS, structuredOutput: { status: 'skipped' } }, testedFor: 'same' }],
  ])('a stored test does not hold when it was %s', (_when, stored) => {
    expect(proof.holds({ ...stored, testedFor: stored.testedFor && proof.hashOf(subject) }, subject)).toBe(false);
  });
});
