import { Body, Controller, HttpCode, HttpStatus, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../decorators/public.decorator';
import { AllowDuringPasswordChange } from '../decorators/password-change.decorator';
import { CurrentUser } from '../decorators/current-user.decorator';
import { ApiWebSession } from '../../openapi/api-credentials';
import { RequestUser } from '../interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { COOKIE_OPTIONS, REFRESH_TOKEN_COOKIE, assertWebSession } from '../auth.controller';
import { PasswordChangeService } from './password-change.service';
import { PasswordChangeDto } from './password-change.dto';
import { PasswordEnabledGuard } from './password-enabled.guard';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { PasswordLoginService } from './password-login.service';
import { PasswordLoginDto, PasswordLoginResponseDto } from './password-login.dto';
import { ApiTag } from '../../openapi/api-tags';
import { ApiBareData } from '../../openapi/response-schema';
import { PasswordSessionSchema } from '../auth.responses';

/**
 * Email and password sign-in (AUTH.4, epic #381). Public; 404 while
 * password sign-in is off (#477: the auth.password.enabled setting).
 */
@ApiTag('SIGN_IN')
@Controller('auth')
export class PasswordAuthController {
  constructor(
    private readonly passwordLogin: PasswordLoginService,
    private readonly passwordChange: PasswordChangeService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PasswordEnabledGuard, LoginRateLimitGuard)
  @ApiOperation({
    summary: 'Sign in with email and password',
    description:
      'Public. Returns the same web session as single sign-on: an access token in the body and the ' +
      'refresh_token HttpOnly cookie. Every failure (unknown email, wrong password, disabled user, ' +
      'email not allowlisted, no password set) is the same 401 INVALID_CREDENTIALS. After ' +
      '`auth.password.lockoutThreshold` failures (default 5) the email is locked for ' +
      '`lockoutMinutes` (default 15): 423 ACCOUNT_LOCKED, for unknown emails too. 10 attempts per ' +
      'client address per minute, then 429 with Retry-After. When the password must be changed, ' +
      '`passwordChangeRequired` is true and the token carries `pcr: true`. 404 when password ' +
      'sign-in is off (Administration → Authentication).',
  })
  @ApiBody({ type: PasswordLoginDto })
  @ApiBareData(PasswordSessionSchema, { description: '{ data: { accessToken, expiresIn, passwordChangeRequired } }' })
  @ApiResponse({ status: 400, description: 'Body is not valid' })
  @ApiResponse({ status: 401, description: 'INVALID_CREDENTIALS: the email or password is not correct' })
  @ApiResponse({ status: 404, description: 'Password sign-in is off' })
  @ApiResponse({ status: 423, description: 'ACCOUNT_LOCKED, details.retryAfterSeconds' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS, Retry-After header' })
  async login(
    @Body() body: PasswordLoginDto,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<{ data: PasswordLoginResponseDto }> {
    const result = await this.passwordLogin.login(body.email, body.password);
    res.setCookie(REFRESH_TOKEN_COOKIE, result.refreshToken!, COOKIE_OPTIONS);
    res.header('Cache-Control', 'no-store');
    return {
      data: {
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
        passwordChangeRequired: result.passwordChangeRequired,
      },
    };
  }

  @Post('password/change')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(PasswordEnabledGuard, JwtAuthGuard)
  @AllowDuringPasswordChange()
  @ApiWebSession()
  @ApiOperation({
    summary: 'Change or set your own password',
    description:
      'Web session only (a personal access token is refused with 403). Verifies `currentPassword`; a wrong ' +
      'one is 401 INVALID_CURRENT_PASSWORD and counts toward the sign-in lockout (423 ACCOUNT_LOCKED). ' +
      '`currentPassword` may be left out only when the user has no password yet or must change it, and ' +
      'only from a session that signed in less than 10 minutes ago (else 401 REAUTH_REQUIRED). The new ' +
      'password must pass the policy and differ from the current one (400 PASSWORD_POLICY, ' +
      '`details.failures` may include `same_as_current`). Clears "must change", signs out every other ' +
      'session and keeps this one. After a forced change call POST /api/auth/refresh for a token without ' +
      'the restriction. Audited `auth.password_changed` or `auth.password_set`. 404 when password ' +
      'sign-in is off.',
  })
  @ApiBody({ type: PasswordChangeDto })
  @ApiResponse({ status: 204, description: 'Password changed' })
  @ApiResponse({ status: 400, description: 'PASSWORD_POLICY, or the body is not valid' })
  @ApiResponse({ status: 401, description: 'INVALID_CURRENT_PASSWORD or REAUTH_REQUIRED' })
  @ApiResponse({ status: 403, description: 'WEB_SESSION_REQUIRED: a personal access token was used' })
  @ApiResponse({ status: 404, description: 'Password sign-in is off' })
  @ApiResponse({ status: 423, description: 'ACCOUNT_LOCKED, details.retryAfterSeconds' })
  async change(
    @Body() body: PasswordChangeDto,
    @CurrentUser() user: RequestUser,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<void> {
    assertWebSession(req);
    await this.passwordChange.change(
      { id: user.id, email: user.email, authTime: user.authTime },
      body,
      req.cookies?.[REFRESH_TOKEN_COOKIE],
    );
    res.header('Cache-Control', 'no-store');
  }
}
