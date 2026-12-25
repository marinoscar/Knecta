import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { OIDCStrategy, IProfile, VerifyCallback } from 'passport-azure-ad';
import { OAUTH_STATE_LIFETIME_SECONDS, deriveCookieKey } from './oauth-state-cookies';

/**
 * Microsoft OIDC profile information extracted from the provider
 *
 * Note: Azure AD OIDC does not return a profile picture URL in the
 * standard token claims. Photo retrieval requires a separate Microsoft
 * Graph API call which is out of scope for the initial OAuth flow.
 */
export interface MicrosoftProfile {
  id: string;
  email: string;
  displayName: string;
  picture?: string;
}

/** Cookie path of the Microsoft sign-in state cookies: the two Microsoft routes. */
export const MICROSOFT_STATE_COOKIE_PATH = '/api/auth/microsoft';

/** Tenant of personal Microsoft accounts. */
const CONSUMER_TENANT_ID = '9188040d-6c67-4c5b-b112-36a304b66dad';
/** `MICROSOFT_TENANT_ID` values that accept accounts of more than one tenant. */
const MULTI_TENANT_ENDPOINTS = new Set(['common', 'organizations', 'consumers']);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** `xms_edov`: Microsoft's "the owner of the email's domain is verified" claim. */
const isVerifiedDomainOwner = (value: unknown): boolean =>
  value === true || value === 1 || value === 'true' || value === '1';

/**
 * Why a Microsoft sign-in was refused. The class name and the `reason` are
 * logged; the message never holds a claim value and is not shown to the person.
 */
export class MicrosoftSignInRefusedError extends Error {
  constructor(public readonly reason: string, message: string) {
    super(message);
    this.name = 'MicrosoftSignInRefusedError';
  }
}

/**
 * Checks the claims of a Microsoft ID token whose signature, audience, expiry
 * and nonce the OIDC library has already verified, and returns the profile.
 *
 * Issuer:
 * - A specific tenant: the library validates `iss` against the tenant's
 *   metadata; here the token's `tid` must also be that tenant.
 * - `common`, `organizations`, `consumers`: there is no single issuer, so
 *   `iss` must be the Microsoft v2.0 issuer of the token's own `tid`.
 *
 * Email (the key Knecta links accounts and checks the allowlist by):
 * - A specific tenant is the operator's own directory, so its `email`,
 *   `preferred_username` and `upn` are trusted, in that order.
 * - With several tenants, the administrator of ANY tenant can set the `email`
 *   of one of its users to someone else's address. It is accepted only when
 *   the token says the owner of the email's domain was verified
 *   (`xms_edov`), and no other claim is used in its place.
 */
export function microsoftProfileFromClaims(
  profile: IProfile,
  configuredTenant: string,
): MicrosoftProfile {
  const claims: Record<string, unknown> = profile?._json ?? {};
  const tenant = configuredTenant.toLowerCase();
  const multiTenant = MULTI_TENANT_ENDPOINTS.has(tenant);

  const oid = text(claims.oid) || text(profile?.oid);
  if (!oid) {
    throw new MicrosoftSignInRefusedError('no_object_id', 'The Microsoft account has no object id.');
  }

  const tid = text(claims.tid).toLowerCase();
  if (multiTenant) {
    if (!GUID.test(tid)) {
      throw new MicrosoftSignInRefusedError('no_tenant', 'The Microsoft sign-in names no tenant.');
    }
    if (text(claims.iss) !== `https://login.microsoftonline.com/${tid}/v2.0`) {
      throw new MicrosoftSignInRefusedError(
        'issuer_mismatch',
        'The Microsoft sign-in was not issued by the tenant it names.',
      );
    }
    if (tenant === 'consumers' && tid !== CONSUMER_TENANT_ID) {
      throw new MicrosoftSignInRefusedError('tenant_not_allowed', 'Only personal Microsoft accounts can sign in.');
    }
    if (tenant === 'organizations' && tid === CONSUMER_TENANT_ID) {
      throw new MicrosoftSignInRefusedError('tenant_not_allowed', 'Only work or school accounts can sign in.');
    }
  } else if (GUID.test(tenant) && tid !== tenant) {
    throw new MicrosoftSignInRefusedError(
      'tenant_not_allowed',
      'The Microsoft account belongs to a different organization.',
    );
  }

  let email: string;
  if (multiTenant) {
    email = text(claims.email);
    if (!email || !isVerifiedDomainOwner(claims.xms_edov)) {
      throw new MicrosoftSignInRefusedError(
        'email_not_verified',
        'Microsoft did not confirm who owns this email address. Ask your administrator to set ' +
          'MICROSOFT_TENANT_ID to your organization, or to add the "email" and "xms_edov" optional ' +
          'claims to the app registration.',
      );
    }
  } else {
    email = text(claims.email) || text(claims.preferred_username) || text(profile?.upn);
    if (!email) {
      throw new MicrosoftSignInRefusedError('no_email', 'No email found in Microsoft profile');
    }
  }

  return {
    id: oid,
    email,
    displayName: text(profile?.displayName) || text(claims.name) || email,
    picture: undefined, // Azure AD OIDC does not return picture in token claims
  };
}

/**
 * Microsoft Azure AD OIDC authentication strategy
 *
 * Handles the OIDC flow with Microsoft identity platform:
 * 1. Redirects user to Microsoft login, with a random `state` and `nonce`
 * 2. Microsoft redirects back to callback URL with authorization code
 * 3. Strategy exchanges code for tokens and validates the ID token
 * 4. Extracts user profile information from the ID token claims
 *
 * State and nonce (issue #783): the API has no server session, so the library
 * keeps them in an encrypted cookie (`useCookieInsteadOfSession`) that the
 * Microsoft guard reads and writes through `oauth-state-cookies.ts`. A callback
 * without the cookie of the browser that started the sign-in is refused, and so
 * is an ID token whose nonce is not the one in that cookie. The cookie key is
 * derived from the JWT secret; no key is stored in code.
 *
 * Supports both single-tenant (specific tenantId) and multi-tenant
 * ('common') configurations via the MICROSOFT_TENANT_ID environment variable;
 * see `microsoftProfileFromClaims` for what each accepts.
 */
@Injectable()
export class MicrosoftStrategy extends PassportStrategy(OIDCStrategy, 'microsoft') {
  private readonly tenantId: string;

  constructor(private readonly configService: ConfigService) {
    const tenantId = (configService.get<string>('microsoft.tenantId') || 'common').trim();
    const secret = configService.get<string>('jwt.secret') || '';

    super({
      identityMetadata: `https://login.microsoftonline.com/${tenantId}/v2.0/.well-known/openid-configuration`,
      clientID: configService.get<string>('microsoft.clientId') || '',
      clientSecret: configService.get<string>('microsoft.clientSecret') || '',
      redirectUrl: configService.get<string>('microsoft.callbackUrl') || '',
      responseType: 'code',
      responseMode: 'query',
      scope: ['openid', 'profile', 'email'],
      // Allow HTTP redirect URLs in non-production environments only
      allowHttpForRedirectUrl: configService.get<string>('nodeEnv') !== 'production',
      // A specific tenant: the library checks `iss` against the tenant's metadata.
      // Several tenants have no single issuer for the library to compare with:
      // `validate` checks `iss` against the token's own tenant instead.
      validateIssuer: !MULTI_TENANT_ENDPOINTS.has(tenantId.toLowerCase()),
      // State and nonce in an encrypted cookie: there is no server session.
      useCookieInsteadOfSession: true,
      cookieEncryptionKeys: [
        {
          key: deriveCookieKey(secret, 'knecta:microsoft-oidc-state:key:v1', 32),
          iv: deriveCookieKey(secret, 'knecta:microsoft-oidc-state:iv:v1', 12),
        },
      ],
      nonceLifetime: OAUTH_STATE_LIFETIME_SECONDS,
      nonceMaxAmount: 5,
      // Never log a token, a code or a claim.
      loggingNoPII: true,
      passReqToCallback: false as const,
    });

    this.tenantId = tenantId;
  }

  /**
   * Validates the Microsoft OIDC response and extracts user profile
   *
   * @param profile - User profile extracted from the verified Microsoft ID token
   * @param done - Passport callback
   */
  async validate(profile: IProfile, done: VerifyCallback): Promise<void> {
    let microsoftProfile: MicrosoftProfile;
    try {
      microsoftProfile = microsoftProfileFromClaims(profile, this.tenantId);
    } catch (error) {
      return done(error as Error, null);
    }
    done(null, microsoftProfile);
  }
}
