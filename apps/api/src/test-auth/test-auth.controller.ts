import {
  Controller,
  Post,
  Body,
  UseGuards,
  Res,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import { Public } from '../auth/decorators/public.decorator';
import { signInRedirectUrl } from '../auth/sign-in-redirect';
import { TestEnvironmentGuard } from './guards/test-environment.guard';
import { TestAuthService } from './test-auth.service';
import { TestLoginDto } from './dto/test-login.dto';

const REFRESH_TOKEN_COOKIE = 'refresh_token';
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/api/auth',
  maxAge: 14 * 24 * 60 * 60, // 14 days in seconds
};

@ApiExcludeController()
@Controller('auth/test')
export class TestAuthController {
  private readonly logger = new Logger(TestAuthController.name);

  constructor(
    private readonly testAuthService: TestAuthService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * POST /auth/test/login
   * Test authentication endpoint - bypasses OAuth for E2E testing
   */
  @Public()
  @Post('login')
  @UseGuards(TestEnvironmentGuard)
  @ApiOperation({
    summary: 'Test login (non-production only)',
    description:
      'Authenticate as any user for testing purposes. Only available in non-production environments.',
  })
  @ApiResponse({
    status: 302,
    description: 'Redirects to `/auth/callback` of the web app, with `token` and `expiresIn` in the fragment',
  })
  @ApiResponse({
    status: 403,
    description: 'Forbidden - only available in non-production environments',
  })
  async testLogin(
    @Body() dto: TestLoginDto,
    @Res() res: FastifyReply,
  ): Promise<void> {
    this.logger.log(`Test login request for: ${dto.email}`);

    const result = await this.testAuthService.loginAsTestUser(dto);

    // Set refresh token in HttpOnly cookie
    res.setCookie(REFRESH_TOKEN_COOKIE, result.refreshToken, COOKIE_OPTIONS);

    // Redirect to frontend with the access token in the fragment; never log the address
    const appUrl = this.configService.get<string>('appUrl');
    this.logger.log('Test sign-in completed');
    return res.status(302).redirect(signInRedirectUrl(appUrl, result));
  }
}
