/**
 * What a passed test of a model proves, and for what (#1390).
 *
 * A test holds for one provider configuration, one model name and one set of
 * step settings. Those are hashed with a key, so the hash can be stored
 * (`llm_models.tested_for`) and says nothing about the configuration, which
 * holds credentials. A model needs a test as soon as the hash of what is
 * stored now is another one: nothing has to be marked when a provider is
 * edited, and a test that ran while someone edited it proves nothing.
 *
 * `testToken` is the same proof for a model that is not saved yet, handed to
 * the client for 15 minutes in place of a second, paid test.
 */
import { createHmac, hkdfSync, timingSafeEqual } from 'crypto';
import type { ProviderTestChecks } from './provider-test';
import type { ModelSteps } from './phase-request';

export const TEST_TOKEN_TTL_MS = 15 * 60_000;

export interface TestSubject {
  providerId: string;
  /** The decrypted configuration */
  config: Record<string, unknown>;
  /** The exact name at the provider */
  model: string;
  steps: ModelSteps | null;
}

/** The result columns of a stored model. */
export interface StoredTest {
  lastTestChecks: unknown;
  testedFor: string | null;
}

export class ModelTestProof {
  private readonly hashKey: Buffer;
  private readonly tokenKey: Buffer;

  /** `secret` is the encryption key of the server; each use gets a key of its own, derived from it. */
  constructor(secret: Buffer) {
    const derive = (purpose: string) => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), purpose, 32));
    this.hashKey = derive('knecta:llm-model-test:subject:v1');
    this.tokenKey = derive('knecta:llm-model-test:token:v1');
  }

  hashOf({ providerId, config, model, steps }: TestSubject): string {
    const text = canonical([providerId, config, model, withoutEmptySteps(steps) ?? {}]);
    return createHmac('sha256', this.hashKey).update(text).digest('hex');
  }

  /** Keyed hash of an address, so that a change shows and the address itself does not (`pinned-model.ts`). */
  hashOfAddress(address: string): string {
    return createHmac('sha256', this.hashKey).update(`address ${address}`).digest('hex');
  }

  /** `<expiry>.<signature>`: nothing of the subject is in it. */
  issueToken(subject: TestSubject, now = Date.now()): string {
    const expiresAt = now + TEST_TOKEN_TTL_MS;
    return `${expiresAt}.${this.sign(expiresAt, subject).toString('base64url')}`;
  }

  verifyToken(token: string, subject: TestSubject, now = Date.now()): boolean {
    const [, expiry, signature] = /^(\d{1,15})\.([\w-]{43})$/.exec(token) ?? [];
    if (!expiry || !signature) return false;
    const given = Buffer.from(signature, 'base64url');
    const expected = this.sign(Number(expiry), subject);
    return given.length === expected.length && timingSafeEqual(given, expected) && now < Number(expiry);
  }

  /** Whether the stored result is a passed test of what is stored now. */
  holds(stored: StoredTest, subject: TestSubject): boolean {
    return allChecksPassed(stored.lastTestChecks) && stored.testedFor === this.hashOf(subject);
  }

  private sign(expiresAt: number, subject: TestSubject): Buffer {
    return createHmac('sha256', this.tokenKey).update(`${expiresAt}.${this.hashOf(subject)}`).digest();
  }
}

/** A model passes with all three checks; `success` of a test is its connection alone. */
export function allChecksPassed(checks: unknown): boolean {
  const { connection, structuredOutput, toolCalling } = (checks ?? {}) as Partial<ProviderTestChecks>;
  return [connection, structuredOutput, toolCalling].every((check) => check?.status === 'passed');
}

/** Steps without empty values and empty entries; null when nothing is left. */
export function withoutEmptySteps(steps: ModelSteps | null | undefined): ModelSteps | null {
  const kept = Object.entries(steps ?? {})
    .map(([phase, step]) => [phase, Object.fromEntries(Object.entries(step ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== ''))] as const)
    .filter(([, step]) => Object.keys(step).length > 0);
  return kept.length > 0 ? (Object.fromEntries(kept) as ModelSteps) : null;
}

/** JSON with sorted keys: a JSONB column does not keep their order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    return `{${entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, v]) => `${JSON.stringify(key)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
