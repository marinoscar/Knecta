import { Body, Controller, HttpCode, HttpStatus, Post, Res, UseGuards } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import { Public } from '../decorators/public.decorator';
import { COOKIE_OPTIONS, REFRESH_TOKEN_COOKIE } from '../auth.controller';
import { PasswordEnabledGuard } from './password-enabled.guard';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { PasswordLoginService } from './password-login.service';
import { PasswordLoginDto, PasswordLoginResponseDto } from './password-login.dto';

/**
 * Email and password sign-in (AUTH.4, epic #381). Public; 404 while
 * AUTH_PASSWORD_ENABLED is off.
 */
@ApiTags('Authentication')
@Controller('auth')
export class PasswordAuthController {
  constructor(private readonly passwordLogin: PasswordLoginService) {}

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
      'sign-in is off (AUTH_PASSWORD_ENABLED).',
  })
  @ApiBody({ type: PasswordLoginDto })
  @ApiResponse({ status: 200, description: '{ data: { accessToken, expiresIn, passwordChangeRequired } }', type: PasswordLoginResponseDto })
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
}
