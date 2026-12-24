import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, VerifyCallback, Profile } from 'passport-google-oauth20';
import { randomBytes } from 'crypto';
import {
  OAUTH_STATE_LIFETIME_SECONDS,
  OAuthStateCookieResponse,
  oauthStateCookieResponseFor,
} from './oauth-state-cookies';

/** Cookie path of the Google sign-in state cookies: the two Google routes. */
export const GOOGLE_STATE_COOKIE_PATH = '/api/auth/google';

const STATE_COOKIE_PREFIX = 'knecta-oauth-state.google.';
const STATE_FORMAT = /^[A-Za-z0-9_-]{32}$/;

type StateRequest = { cookies?: Record<string, string> };
type StoreCallback = (err: Error | null, state?: string) => void;
type VerifyStateCallback = (err: Error | null, ok?: boolean, info?: { message: string }) => void;

/**
 * Keeps the `state` of a Google authorization request in a cookie of the
 * browser that started it (issue #783): the API has no server session. The
 * callback is accepted only when its `state` names a cookie this browser holds,
 * which stops a callback planted in another person's browser (sign-in CSRF).
 * The state is 24 random bytes; the cookie is HttpOnly and lives 10 minutes.
 */
export class GoogleStateCookieStore {
  store(req: StateRequest, callback: StoreCallback): void {
    const response = oauthStateCookieResponseFor(req);
    if (!response) {
      return callback(new Error('Google sign-in state cannot be stored for this request'));
    }
    const state = randomBytes(24).toString('base64url');
    response.cookie(`${STATE_COOKIE_PREFIX}${state}`, '1', {
      maxAge: OAUTH_STATE_LIFETIME_SECONDS * 1000,
    });
    callback(null, state);
  }

  verify(req: StateRequest, providedState: string, callback: VerifyStateCallback): void {
    const refuse = () =>
      callback(null, false, { message: 'Invalid authorization request state.' });
    if (typeof providedState !== 'string' || !STATE_FORMAT.test(providedState)) return refuse();
    const name = `${STATE_COOKIE_PREFIX}${providedState}`;
    const cookies = req.cookies ?? {};
    if (!Object.prototype.hasOwnProperty.call(cookies, name) || cookies[name] !== '1') {
      return refuse();
    }
    // Single use.
    const response: OAuthStateCookieResponse | undefined = oauthStateCookieResponseFor(req);
    response?.clearCookie(name);
    callback(null, true);
  }
}

/**
 * Google OAuth profile information extracted from the provider
 */
export interface GoogleProfile {
  id: string;
  email: string;
  displayName: string;
  picture?: string;
}

/**
 * Google OAuth 2.0 authentication strategy
 *
 * Handles the OAuth flow with Google:
 * 1. Redirects user to Google login
 * 2. Google redirects back to callback URL
 * 3. Strategy checks the `state` of the callback, then exchanges the authorization code
 * 4. Extracts user profile information
 */
@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  constructor(private readonly configService: ConfigService) {
    super({
      clientID: configService.get<string>('google.clientId') || '',
      clientSecret: configService.get<string>('google.clientSecret') || '',
      callbackURL: configService.get<string>('google.callbackUrl') || '',
      scope: ['email', 'profile'],
      // `state` kept in a cookie and checked on the callback (no server session).
      store: new GoogleStateCookieStore() as any,
    });
  }

  /**
   * Validates the Google OAuth response and extracts user profile
   *
   * @param accessToken - OAuth access token (not used in our implementation)
   * @param refreshToken - OAuth refresh token (not used in our implementation)
   * @param profile - User profile from Google
   * @param done - Passport callback
   */
  async validate(
    accessToken: string,
    refreshToken: string,
    profile: Profile,
    done: VerifyCallback,
  ): Promise<void> {
    const { id, emails, displayName, photos } = profile;

    // Extract email from profile
    const email = emails?.[0]?.value;
    if (!email) {
      return done(new Error('No email found in Google profile'), false);
    }

    // Build standardized profile object
    const googleProfile: GoogleProfile = {
      id,
      email,
      displayName,
      picture: photos?.[0]?.value,
    };

    done(null, googleProfile);
  }
}
