import {
  Controller,
  Get,
  Post,
  UseGuards,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  Logger,
  UnauthorizedException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseSeedException } from '../common/exceptions/database-seed.exception';
import {
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { FastifyRequest, FastifyReply } from 'fastify';
import { AuthService, FullTokenResponse } from './auth.service';
import { GoogleOAuthGuard } from './guards/google-oauth.guard';
import { MicrosoftOAuthGuard } from './guards/microsoft-oauth.guard';
import { OAuthCallback, OAuthProvider } from './oauth-callback-refusal';
import { signInRedirectUrl } from './sign-in-redirect';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { ApiSignedIn, ApiWebSession } from '../openapi/api-credentials';
import { Public } from './decorators/public.decorator';
import { AllowDuringPasswordChange } from './decorators/password-change.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { RequestUser } from './interfaces/authenticated-user.interface';
import { GoogleProfile } from './strategies/google.strategy';
import { MicrosoftProfile } from './strategies/microsoft.strategy';
import { AuthProvidersResponseDto } from './dto/auth-provider.dto';
import { CurrentUserDto } from './dto/auth-user.dto';
import { ApiTag } from '../openapi/api-tags';
import { ApiBareData, ApiData } from '../openapi/response-schema';
import { AuthProvidersSchema, CurrentUserSchema, RefreshedSessionSchema } from './auth.responses';

export const REFRESH_TOKEN_COOKIE = 'refresh_token';
/** Refresh cookie options, shared by single sign-on and password sign-in. */
export const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/api/auth',
  maxAge: 14 * 24 * 60 * 60, // 14 days in seconds (cookie spec uses seconds)
};

/**
 * Session-management routes are for the signed-in user's web session only: a
 * personal access token (a script, CLI or CI credential) is refused with 403,
 * as the OAuth consent decision does.
 */
export function assertWebSession(req: FastifyRequest): void {
  if (req.authCredential?.kind === 'pat') {
    throw new ForbiddenException({
      code: 'WEB_SESSION_REQUIRED',
      message: 'A personal access token cannot be used here; sign in to the web app.',
    });
  }
}

@ApiTag('SIGN_IN')
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * GET /auth/providers
   * Returns list of enabled OAuth providers
   */
  @Public()
  @Get('providers')
  @ApiOperation({
    summary: 'List enabled sign-in methods',
    description:
      'Returns the OAuth providers that are configured (client id and secret set) and whether email and password sign-in is on ' +
      '(the auth.password.enabled setting, switched in Administration → Authentication, or forced on when no single sign-on provider is configured).',
  })
  @ApiBareData(AuthProvidersSchema, { description: 'Enabled sign-in methods' })
  async getProviders(): Promise<{ data: AuthProvidersResponseDto }> {
    const providers = await this.authService.getEnabledProviders();
    return {
      data: {
        providers,
        password: { enabled: await this.authService.isPasswordEnabled() },
      },
    };
  }

  /**
   * GET /auth/google
   * Initiates Google OAuth flow
   */
  @Public()
  @Get('google')
  @UseGuards(GoogleOAuthGuard)
  @ApiOperation({
    summary: 'Start Google sign-in',
    description: 'Redirects to Google OAuth consent screen',
  })
  @ApiResponse({
    status: 302,
    description: 'Redirects to Google OAuth',
  })
  @ApiResponse({ status: 404, description: 'Google sign-in is not configured' })
  async googleAuth() {
    // Guard handles the redirect to Google
  }

  /**
   * GET /auth/google/callback
   * Google OAuth callback endpoint
   */
  @Public()
  @Get('google/callback')
  @OAuthCallback()
  @UseGuards(GoogleOAuthGuard)
  @ApiOperation({
    summary: 'Complete Google sign-in',
    description: 'Handles the OAuth callback from Google and redirects to the web app',
  })
  @ApiResponse({
    status: 302,
    description:
      'Redirects to `/auth/callback` of the web app: with `token` and `expiresIn` in the fragment when signed in; with `error` in the query when refused. ' +
      'A sign-in refused before the account is looked up has a fixed code: `sign_in_cancelled` (Google answered `access_denied`), ' +
      '`sign_in_expired` (the state cookie of the browser that started it is missing, expired, used or does not match) or ' +
      '`authentication_failed` (anything else). A refused sign-in sets no session.',
  })
  @ApiResponse({ status: 404, description: 'Google sign-in is not configured' })
  async googleAuthCallback(
    @Req() req: FastifyRequest & { user?: GoogleProfile },
    @Res() res: FastifyReply,
  ) {
    try {
      const profile = req.user;
      if (!profile) {
        this.logger.error('No profile found in Google OAuth callback');
        const appUrl = this.configService.get<string>('appUrl');
        return res.redirect(`${appUrl}/auth/callback?error=authentication_failed`);
      }
      const tokens = await this.authService.handleGoogleLogin(profile);
      return this.handleOAuthRedirect(res, tokens, 'google');
    } catch (error) {
      return this.handleOAuthError(res, error);
    }
  }

  /**
   * Shared OAuth callback handler
   * Sets refresh token cookie and redirects to frontend with the access token
   * in the fragment. The address is never logged: it holds the token.
   */
  private handleOAuthRedirect(
    res: FastifyReply,
    tokens: FullTokenResponse,
    provider: OAuthProvider,
  ): void {
    res.setCookie(REFRESH_TOKEN_COOKIE, tokens.refreshToken!, COOKIE_OPTIONS);
    const appUrl = this.configService.get<string>('appUrl');
    this.logger.log(`Single sign-on completed: provider=${provider}`);
    res.status(302).redirect(signInRedirectUrl(appUrl, tokens));
  }

  /**
   * Shared OAuth error handler
   * Redirects to frontend with sanitized error message
   */
  private handleOAuthError(res: FastifyReply, error: unknown): void {
    if (error instanceof DatabaseSeedException) {
      this.logger.error(
        'Database seed error during OAuth callback - seeds have not been run',
        { error: (error as Error).message, stack: (error as Error).stack },
      );
    } else {
      this.logger.error('Error in OAuth callback', error);
    }
    const appUrl = this.configService.get<string>('appUrl');
    // Only a sentence of our own: another error can name a host or a login
    const errorMessage = error instanceof HttpException
      ? encodeURIComponent(error.message.replace(/[\r\n]/g, ' ').substring(0, 200))
      : 'authentication_failed';
    res.redirect(`${appUrl}/auth/callback?error=${errorMessage}`);
  }

  /**
   * GET /auth/microsoft
   * Initiates Microsoft OAuth flow
   */
  @Public()
  @Get('microsoft')
  @UseGuards(MicrosoftOAuthGuard)
  @ApiOperation({
    summary: 'Start Microsoft sign-in',
    description: 'Redirects to Microsoft OAuth consent screen',
  })
  @ApiResponse({
    status: 302,
    description: 'Redirects to Microsoft OAuth',
  })
  @ApiResponse({ status: 404, description: 'Microsoft sign-in is not configured' })
  async microsoftAuth() {
    // Guard handles the redirect to Microsoft
  }

  /**
   * GET /auth/microsoft/callback
   * Microsoft OAuth callback endpoint
   */
  @Public()
  @Get('microsoft/callback')
  @OAuthCallback()
  @UseGuards(MicrosoftOAuthGuard)
  @ApiOperation({
    summary: 'Complete Microsoft sign-in',
    description: 'Handles the OAuth callback from Microsoft and redirects to the web app',
  })
  @ApiResponse({
    status: 302,
    description:
      'Redirects to `/auth/callback` of the web app: with `token` and `expiresIn` in the fragment when signed in; with `error` in the query when refused. ' +
      'A sign-in refused before the account is looked up has a fixed code: `sign_in_cancelled` (Microsoft answered `access_denied`), ' +
      '`sign_in_expired` (the state cookie of the browser that started it is missing, expired, used or does not match) or ' +
      '`authentication_failed` (anything else). A refused sign-in sets no session.',
  })
  @ApiResponse({ status: 404, description: 'Microsoft sign-in is not configured' })
  async microsoftAuthCallback(
    @Req() req: FastifyRequest & { user?: MicrosoftProfile },
    @Res() res: FastifyReply,
  ) {
    try {
      const profile = req.user;
      if (!profile) {
        this.logger.error('No profile found in Microsoft OAuth callback');
        const appUrl = this.configService.get<string>('appUrl');
        return res.redirect(`${appUrl}/auth/callback?error=authentication_failed`);
      }
      const tokens = await this.authService.handleMicrosoftLogin(profile);
      return this.handleOAuthRedirect(res, tokens, 'microsoft');
    } catch (error) {
      return this.handleOAuthError(res, error);
    }
  }

  /**
   * GET /auth/me
   * Returns current authenticated user information
   */
  @Get('me')
  @UseGuards(JwtAuthGuard)
  @AllowDuringPasswordChange()
  @ApiSignedIn()
  @ApiOperation({
    summary: 'Get the current user',
    description:
      'Returns information about the currently authenticated user, with how they sign in ' +
      '(`signInMethods`), their password status (`password`: set, changedAt, mustChange; never the ' +
      'password), the number of live sessions (`activeSessions`) and `passwordChangeRequired`.',
  })
  @ApiBareData(CurrentUserSchema, { description: 'Current user information' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized - invalid or missing token',
  })
  async getCurrentUser(
    @CurrentUser() user: RequestUser,
  ): Promise<{ data: CurrentUserDto }> {
    const currentUser = await this.authService.getCurrentUser(user.id, {
      passwordChangeRequired: user.passwordChangeRequired === true,
    });
    return {
      data: currentUser,
    };
  }

  /**
   * POST /auth/refresh
   * Refresh access token using refresh token from cookie
   */
  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refresh the access token',
    description: 'Exchanges a refresh token for a new access token',
  })
  @ApiData(RefreshedSessionSchema, { description: 'New access token' })
  @ApiResponse({
    status: 401,
    description: 'Invalid or expired refresh token',
  })
  async refresh(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const refreshToken = req.cookies[REFRESH_TOKEN_COOKIE];

    if (!refreshToken) {
      throw new UnauthorizedException('No refresh token provided');
    }

    const tokens = await this.authService.refreshAccessToken(refreshToken);

    // Set new refresh token in cookie (rotation)
    res.setCookie(REFRESH_TOKEN_COOKIE, tokens.refreshToken!, COOKIE_OPTIONS);

    // Return new access token
    return {
      accessToken: tokens.accessToken,
      expiresIn: tokens.expiresIn,
    };
  }

  /**
   * POST /auth/logout
   * Logout current user and revoke refresh token
   */
  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @AllowDuringPasswordChange()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiSignedIn()
  @ApiOperation({
    summary: 'Sign out',
    description: 'Logout endpoint and revoke refresh token',
  })
  @ApiResponse({
    status: 204,
    description: 'Logout successful',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized - invalid or missing token',
  })
  async logout(
    @CurrentUser() user: RequestUser,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<void> {
    const refreshToken = req.cookies[REFRESH_TOKEN_COOKIE];

    await this.authService.logout(user.id, refreshToken);

    // Clear refresh token cookie
    res.clearCookie(REFRESH_TOKEN_COOKIE, { path: '/api/auth' });

    this.logger.log(`User logged out: ${user.email}`);
  }

  /**
   * POST /auth/logout-all
   * Logout from all devices by revoking all refresh tokens
   */
  @Post('logout-all')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiSignedIn()
  @ApiOperation({
    summary: 'Sign out of every device',
    description: 'Revoke all refresh tokens for the current user',
  })
  @ApiResponse({
    status: 204,
    description: 'All tokens revoked successfully',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized - invalid or missing token',
  })
  async logoutAll(
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<void> {
    await this.authService.revokeAllUserTokens(user.id);

    // Clear refresh token cookie
    res.clearCookie(REFRESH_TOKEN_COOKIE, { path: '/api/auth' });

    this.logger.log(`User logged out from all devices: ${user.email}`);
  }

  /**
   * POST /auth/logout-others
   * Sign out every other session, keep this one ("Sign out everywhere else")
   */
  @Post('logout-others')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiWebSession()
  @ApiOperation({
    summary: 'Sign out everywhere else',
    description:
      'Revokes every refresh token of the current user except the one in this request\'s refresh_token ' +
      'cookie. Web session only (a personal access token is refused with 403). Audited `auth.sessions_revoked`.',
  })
  @ApiResponse({ status: 204, description: 'Other sessions revoked' })
  @ApiResponse({ status: 401, description: 'Unauthorized - invalid or missing token' })
  @ApiResponse({ status: 403, description: 'WEB_SESSION_REQUIRED: a personal access token was used' })
  async logoutOthers(
    @CurrentUser() user: RequestUser,
    @Req() req: FastifyRequest,
  ): Promise<void> {
    assertWebSession(req);
    const refreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE];
    if (!refreshToken) {
      // Without this session's refresh token every session would go,
      // including this one: refuse rather than guess.
      throw new UnauthorizedException({
        code: 'NO_REFRESH_TOKEN',
        message: 'No refresh token provided',
      });
    }
    const count = await this.authService.revokeOtherSessions(user.id, refreshToken);
    await this.authService.recordAudit('auth.sessions_revoked', user.id, { count });
    this.logger.log(`User ${user.id} signed out ${count} other session(s)`);
  }
}
