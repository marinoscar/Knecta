import {
  applyDecorators,
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  ExecutionContext,
  Logger,
  SetMetadata,
  UseFilters,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FastifyReply } from 'fastify';
import { oauthStateWasAccepted } from './strategies/oauth-state-cookies';

/**
 * A refused Google or Microsoft sign-in, on the callback routes only (issue
 * #877). The person is in a browser, so the answer is a redirect to the web app
 * with one of three fixed codes, not a JSON error.
 *
 * - The guards call `refuseOnOAuthCallback` around Passport: whatever Passport,
 *   the strategy or the provider refused becomes `OAuthSignInRefusedException`.
 * - `@OAuthCallback()` marks a callback route and gives it the filter that
 *   answers that exception. Other routes of the same guards do not change.
 *
 * A code never carries text of the provider or of the query, and neither does
 * the log line.
 */
export type OAuthProvider = 'google' | 'microsoft';

/** The web page `/auth/callback` has a sentence for each: change both together. */
export type OAuthRefusalCode =
  /** The provider answered `access_denied`. */
  | 'sign_in_cancelled'
  /** The state cookie is missing, expired, used, or not the one of this callback. */
  | 'sign_in_expired'
  /** Anything else: another provider error, the code exchange, a token or email check. */
  | 'authentication_failed';

export class OAuthSignInRefusedException extends Error {
  constructor(
    readonly provider: OAuthProvider,
    readonly code: OAuthRefusalCode,
    cause: unknown,
  ) {
    super('Single sign-on was refused', { cause });
    this.name = 'OAuthSignInRefusedException';
  }
}

type CallbackRequest = { query?: { error?: unknown } };

/**
 * Why the strategy refused a callback, from what it did and not from a message.
 *
 * The two libraries read a callback in a different order. passport-azure-ad
 * checks the state first, so every answer without the right state is
 * `sign_in_expired`. passport-oauth2 (Google) reads the provider's `error`
 * first and does not look at the state then: such an answer is reported by its
 * error, although nothing proves this browser started the sign-in. Neither
 * signs anyone in.
 */
export function oauthRefusalCode(
  provider: OAuthProvider,
  rawRequest: object,
): OAuthRefusalCode {
  const providerError = (rawRequest as CallbackRequest).query?.error;
  const stateWasRead = provider === 'microsoft' || !providerError;
  if (stateWasRead && !oauthStateWasAccepted(rawRequest)) return 'sign_in_expired';
  return providerError === 'access_denied' ? 'sign_in_cancelled' : 'authentication_failed';
}

const OAUTH_CALLBACK_KEY = 'oauthCallback';

/** Runs Passport for a guard; on a callback route a failure is a refused sign-in. */
export async function refuseOnOAuthCallback<T>(
  provider: OAuthProvider,
  context: ExecutionContext,
  rawRequest: object,
  authenticate: () => T | Promise<T>,
): Promise<T> {
  try {
    return await authenticate();
  } catch (error) {
    if (!Reflect.getMetadata(OAUTH_CALLBACK_KEY, context.getHandler())) throw error;
    throw new OAuthSignInRefusedException(provider, oauthRefusalCode(provider, rawRequest), error);
  }
}

/** What may be logged about the cause: its class and Knecta's own reason code, never its text. */
function describeCause(cause: unknown): string {
  if (!(cause instanceof Error) || cause.constructor === Error) return '';
  const reason = cause.name === 'MicrosoftSignInRefusedError' ? (cause as { reason?: string }).reason : undefined;
  return ` error=${cause.constructor.name}${reason ? ` reason=${reason}` : ''}`;
}

/**
 * Sends the browser back to the web app. The reply is Fastify's: Passport has
 * written nothing when it refuses, and the cleared state cookie is already on
 * the reply (see `prepareOAuthStateCookies`).
 */
@Catch(OAuthSignInRefusedException)
export class OAuthSignInRefusedFilter implements ExceptionFilter<OAuthSignInRefusedException> {
  private readonly logger = new Logger(OAuthSignInRefusedFilter.name);

  constructor(private readonly configService: ConfigService) {}

  catch(refusal: OAuthSignInRefusedException, host: ArgumentsHost): void {
    this.logger.warn(
      `Single sign-on refused: provider=${refusal.provider} code=${refusal.code}${describeCause(refusal.cause)}`,
    );
    const appUrl = this.configService.get<string>('appUrl');
    host
      .switchToHttp()
      .getResponse<FastifyReply>()
      .redirect(`${appUrl}/auth/callback?error=${refusal.code}`, 302);
  }
}

/** Marks the callback route of a single sign-on provider: a refused sign-in redirects to the web app. */
export const OAuthCallback = () =>
  applyDecorators(SetMetadata(OAUTH_CALLBACK_KEY, true), UseFilters(OAuthSignInRefusedFilter));
