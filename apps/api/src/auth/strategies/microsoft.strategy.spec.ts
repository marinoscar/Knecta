import { ConfigService } from '@nestjs/config';
import type { IProfile } from 'passport-azure-ad';
import {
  MicrosoftSignInRefusedError,
  MicrosoftStrategy,
  microsoftProfileFromClaims,
} from './microsoft.strategy';

const TID = '11111111-1111-4111-8111-111111111111';
const OTHER_TID = '22222222-2222-4222-8222-222222222222';
const CONSUMER_TID = '9188040d-6c67-4c5b-b112-36a304b66dad';
const MULTI_TENANT = ['common', 'organizations', 'consumers'];

const issuer = (tid: string) => `https://login.microsoftonline.com/${tid}/v2.0`;

/** A tenant the configured endpoint accepts. */
const tidFor = (tenant: string) => (tenant === 'consumers' ? CONSUMER_TID : TID);

/** The profile passport-azure-ad hands to `validate`: claims under `_json`. */
function profile(claims: Record<string, unknown>, top: Record<string, unknown> = {}): IProfile {
  return { _json: claims, oid: claims.oid, ...top } as unknown as IProfile;
}

function validClaims(tid: string, extra: Record<string, unknown> = {}) {
  return {
    oid: 'object-id-secret-1',
    tid,
    iss: issuer(tid),
    name: 'Claim Name',
    email: 'owner@corp.example',
    xms_edov: true,
    ...extra,
  };
}

function refusalOf(claims: Record<string, unknown>, tenant: string, top = {}): MicrosoftSignInRefusedError {
  try {
    microsoftProfileFromClaims(profile(claims, top), tenant);
  } catch (error) {
    expect(error).toBeInstanceOf(MicrosoftSignInRefusedError);
    return error as MicrosoftSignInRefusedError;
  }
  throw new Error('expected the sign-in to be refused');
}

describe('microsoftProfileFromClaims', () => {
  describe('a specific tenant (GUID)', () => {
    const claims = (extra: Record<string, unknown> = {}) => ({
      oid: 'oid-1',
      tid: TID,
      email: 'mail@corp.example',
      preferred_username: 'preferred@corp.example',
      ...extra,
    });

    it('returns the object id, the email claim and the display name, without xms_edov', () => {
      expect(
        microsoftProfileFromClaims(
          profile(claims(), { displayName: 'Ana Pérez', upn: 'upn@corp.example' }),
          TID,
        ),
      ).toEqual({ id: 'oid-1', email: 'mail@corp.example', displayName: 'Ana Pérez', picture: undefined });
    });

    it('falls back to preferred_username when there is no email', () => {
      const result = microsoftProfileFromClaims(
        profile(claims({ email: undefined }), { upn: 'upn@corp.example' }),
        TID,
      );
      expect(result.email).toBe('preferred@corp.example');
    });

    it('falls back to upn when there is no email or preferred_username', () => {
      const result = microsoftProfileFromClaims(
        profile(claims({ email: '  ', preferred_username: undefined }), { upn: 'upn@corp.example' }),
        TID,
      );
      expect(result.email).toBe('upn@corp.example');
    });

    it('takes the display name from the name claim, then the email', () => {
      expect(microsoftProfileFromClaims(profile(claims({ name: 'N' })), TID).displayName).toBe('N');
      expect(microsoftProfileFromClaims(profile(claims()), TID).displayName).toBe('mail@corp.example');
    });

    it('refuses a profile with no email of any kind', () => {
      const error = refusalOf({ oid: 'oid-1', tid: TID }, TID);
      expect(error.reason).toBe('no_email');
    });

    it.each([
      ['of another tenant', OTHER_TID],
      ['missing', undefined],
    ])('refuses a tid %s', (_label, tid) => {
      expect(refusalOf(claims({ tid }), TID).reason).toBe('tenant_not_allowed');
    });

    it('compares the tenant without case', () => {
      const tid = 'abcdef12-1111-4111-8111-abcdefabcdef';
      const result = microsoftProfileFromClaims(profile(claims({ tid: tid.toUpperCase() })), tid);
      expect(result.id).toBe('oid-1');
    });
  });

  describe('a tenant given as a domain name', () => {
    it.each([OTHER_TID, undefined])(
      'does not compare tid (%s): the library checks the issuer',
      (tid) => {
        const result = microsoftProfileFromClaims(
          profile({ oid: 'oid-1', tid, preferred_username: 'a@contoso.example' }),
          'contoso.onmicrosoft.com',
        );
        expect(result.email).toBe('a@contoso.example');
      },
    );
  });

  describe.each(MULTI_TENANT)('MICROSOFT_TENANT_ID=%s', (tenant) => {
    const tid = tidFor(tenant);

    it('accepts a token issued by its own tenant with a verified email', () => {
      expect(microsoftProfileFromClaims(profile(validClaims(tid)), tenant)).toEqual({
        id: 'object-id-secret-1',
        email: 'owner@corp.example',
        displayName: 'Claim Name',
        picture: undefined,
      });
    });

    it('reads the endpoint name without case', () => {
      const claims = validClaims(tid, { xms_edov: false });
      expect(refusalOf(claims, tenant.toUpperCase()).reason).toBe('email_not_verified');
    });

    it.each([
      ['missing', undefined],
      ['not a GUID', 'contoso'],
      ['not a string', 42],
    ])('refuses a tid that is %s', (_label, bad) => {
      expect(refusalOf({ ...validClaims(tid), tid: bad }, tenant).reason).toBe('no_tenant');
    });

    it.each([
      ['another tenant than tid', issuer(OTHER_TID)],
      ['a foreign issuer', 'https://evil.example/v2.0'],
      ['a look-alike host', `https://login.microsoftonline.com.evil.example/${tid}/v2.0`],
      ['the v1 issuer', `https://sts.windows.net/${tid}/`],
      ['a trailing slash', `${issuer(tid)}/`],
      ['the literal tenant placeholder', issuer('{tenantid}')],
      ['missing', undefined],
    ])('refuses an iss that is %s', (_label, iss) => {
      expect(refusalOf({ ...validClaims(tid), iss }, tenant).reason).toBe('issuer_mismatch');
    });

    it.each([true, 1, 'true', '1'])('accepts xms_edov %p', (value) => {
      const result = microsoftProfileFromClaims(profile(validClaims(tid, { xms_edov: value })), tenant);
      expect(result.email).toBe('owner@corp.example');
    });

    it.each([undefined, false, 0, 'false', '0', 'True', 'yes', 2, null])(
      'refuses an email with xms_edov %p',
      (value) => {
        const error = refusalOf(validClaims(tid, { xms_edov: value }), tenant);
        expect(error.reason).toBe('email_not_verified');
      },
    );

    it('uses neither preferred_username nor upn when the email is not verified', () => {
      const error = refusalOf(
        validClaims(tid, {
          email: undefined,
          preferred_username: 'victim@corp.example',
        }),
        tenant,
        { upn: 'victim@corp.example' },
      );
      expect(error.reason).toBe('email_not_verified');
    });
  });

  it('consumers refuses a work tenant', () => {
    expect(refusalOf(validClaims(TID), 'consumers').reason).toBe('tenant_not_allowed');
  });

  it('organizations refuses the consumer tenant', () => {
    expect(refusalOf(validClaims(CONSUMER_TID), 'organizations').reason).toBe('tenant_not_allowed');
  });

  it('common accepts both a work and a personal tenant', () => {
    for (const tid of [TID, CONSUMER_TID]) {
      expect(microsoftProfileFromClaims(profile(validClaims(tid)), 'common').id).toBeTruthy();
    }
  });

  it.each([...MULTI_TENANT, TID, 'contoso.onmicrosoft.com'])(
    'refuses a missing object id (%s)',
    (tenant) => {
      const claims = { ...validClaims(tidFor(tenant)), oid: undefined };
      expect(refusalOf(claims, tenant).reason).toBe('no_object_id');
    },
  );

  it('takes the object id from the profile when the claims have none', () => {
    const result = microsoftProfileFromClaims(
      profile({ ...validClaims(TID), oid: undefined }, { oid: 'top-oid' }),
      TID,
    );
    expect(result.id).toBe('top-oid');
  });

  it('refuses a profile with no claims at all', () => {
    expect(() => microsoftProfileFromClaims({} as IProfile, 'common')).toThrow(
      MicrosoftSignInRefusedError,
    );
  });

  it('never puts a claim value in the message or the reason of a refusal', () => {
    const claims = {
      oid: 'oid-SECRET',
      tid: OTHER_TID,
      iss: 'https://evil-SECRET.example/v2.0',
      email: 'email-SECRET@corp.example',
      preferred_username: 'upn-SECRET@corp.example',
      name: 'name-SECRET',
    };
    const errors = [
      refusalOf({ ...claims, oid: undefined }, 'common'),
      refusalOf({ ...claims, tid: 'tid-SECRET' }, 'common'),
      refusalOf(claims, 'common'),
      refusalOf({ ...claims, iss: issuer(OTHER_TID) }, 'consumers'),
      refusalOf({ ...claims, tid: CONSUMER_TID, iss: issuer(CONSUMER_TID) }, 'organizations'),
      refusalOf({ ...claims, iss: issuer(OTHER_TID) }, 'common'),
      refusalOf(claims, TID),
    ];
    for (const error of errors) {
      const said = `${error.message} ${error.reason}`;
      expect(said).not.toMatch(/SECRET/);
      for (const value of [TID, OTHER_TID, CONSUMER_TID]) expect(said).not.toContain(value);
    }
  });
});

describe('MicrosoftStrategy', () => {
  function build(overrides: Record<string, string> = {}) {
    const values: Record<string, string> = {
      'microsoft.clientId': 'client-id',
      'microsoft.clientSecret': 'client-secret',
      'microsoft.callbackUrl': 'http://localhost/api/auth/microsoft/callback',
      'microsoft.tenantId': 'common',
      'jwt.secret': 'a'.repeat(40),
      nodeEnv: 'test',
      ...overrides,
    };
    const config = { get: (key: string) => values[key] } as unknown as ConfigService;
    return new MicrosoftStrategy(config) as any;
  }

  it('keeps state and nonce in an encrypted cookie and logs no personal data', () => {
    const strategy = build();
    const options = strategy._options;

    expect(options.useCookieInsteadOfSession).toBe(true);
    expect(options.cookieEncryptionKeys).toHaveLength(1);
    expect(options.cookieEncryptionKeys[0].key).toHaveLength(32);
    expect(options.cookieEncryptionKeys[0].iv).toHaveLength(12);
    expect(options.loggingNoPII).toBe(true);
    expect(options.nonceLifetime).toBe(600);
    expect(strategy._cookieContentHandler.maxAge).toBe(600);
  });

  it.each(['common', 'organizations', 'consumers', 'Common', ' common '])(
    'leaves the issuer to validate() for %p',
    (tenant) => {
      expect(build({ 'microsoft.tenantId': tenant })._options.validateIssuer).toBe(false);
    },
  );

  it.each([TID, 'contoso.onmicrosoft.com'])(
    'has the library validate the issuer for %s',
    (tenant) => {
      expect(build({ 'microsoft.tenantId': tenant })._options.validateIssuer).toBe(true);
    },
  );

  it('derives the cookie key from the JWT secret, never the secret itself', () => {
    const secretA = 'a'.repeat(40);
    const first = build({ 'jwt.secret': secretA })._options.cookieEncryptionKeys[0];
    const again = build({ 'jwt.secret': secretA })._options.cookieEncryptionKeys[0];
    const other = build({ 'jwt.secret': 'b'.repeat(40) })._options.cookieEncryptionKeys[0];

    expect(again).toEqual(first);
    expect(other.key).not.toBe(first.key);
    expect(other.iv).not.toBe(first.iv);
    expect(secretA).not.toContain(first.key);
  });

  it('cannot be built without a JWT secret', () => {
    expect(() => build({ 'jwt.secret': '' })).toThrow(/secret is required/);
  });

  it('hands a refusal to Passport as an error and no user', async () => {
    const strategy = build();
    const done = jest.fn();
    await strategy.validate(profile({ ...validClaims(TID), xms_edov: false }), done);

    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeInstanceOf(MicrosoftSignInRefusedError);
    expect(done.mock.calls[0][1]).toBeNull();
  });

  it('hands the checked profile to Passport', async () => {
    const strategy = build();
    const done = jest.fn();
    await strategy.validate(profile(validClaims(TID)), done);

    expect(done).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ id: 'object-id-secret-1', email: 'owner@corp.example' }),
    );
  });
});
