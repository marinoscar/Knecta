import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiQuery,
} from '@nestjs/swagger';
import { DeviceAuthService } from './device-auth.service';
import { Public } from '../auth/decorators/public.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApiSignedIn } from '../openapi/api-credentials';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequestUser } from '../auth/interfaces/authenticated-user.interface';

// Request DTOs
import { DeviceCodeRequestDto } from './dto/device-code-request.dto';
import { DeviceTokenRequestDto } from './dto/device-token-request.dto';
import { DeviceAuthorizeRequestDto } from './dto/device-authorize-request.dto';

// Response DTOs
import { DeviceCodeResponseDto } from './dto/device-code-response.dto';
import { DeviceTokenResponseDto } from './dto/device-token-response.dto';
import { DeviceActivateResponseDto } from './dto/device-activate-response.dto';
import { DeviceAuthorizeResponseDto } from './dto/device-authorize-response.dto';
import { DeviceSessionsResponseDto } from './dto/device-session.dto';
import { ApiTag } from '../openapi/api-tags';
import { ApiBareData } from '../openapi/response-schema';
import { DeviceActivationSchema, DeviceCodeSchema, DeviceDecisionResultSchema, DeviceSessionPageSchema, DeviceTokensSchema } from './device-auth.responses';

@ApiTag('DEVICE_SIGN_IN')
@Controller('auth/device')
export class DeviceAuthController {
  constructor(private readonly deviceAuthService: DeviceAuthService) {}

  /**
   * POST /auth/device/code
   * Generate a new device code pair for device authorization flow
   */
  @Public()
  @Post('code')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Create a device code',
    description:
      'Initiates the device authorization flow by generating a device code and user code pair. ' +
      'The device should poll /auth/device/token while the user authorizes via /device page.',
  })
  @ApiBareData(DeviceCodeSchema, { description: 'Device code generated successfully' })
  async generateCode(
    @Body() body: DeviceCodeRequestDto,
  ): Promise<{ data: DeviceCodeResponseDto }> {
    const result = await this.deviceAuthService.generateDeviceCode(
      body.clientInfo,
    );

    return { data: result };
  }

  /**
   * POST /auth/device/token
   * Poll for device authorization status
   */
  @Public()
  @Post('token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Poll for the tokens of a device',
    description:
      'Device polls this endpoint to check if the user has authorized the device. ' +
      'Returns tokens when approved. Every other outcome is status 400 with the RFC 8628 ' +
      '(section 3.5) body `{ error, error_description }`, sent as is and not in the ' +
      "API's usual error envelope: `authorization_pending` (keep polling), `slow_down` " +
      '(wait 5 seconds longer between polls), `access_denied` and `expired_token` (stop), ' +
      '`invalid_grant` (unknown device code) and `invalid_request`.',
  })
  @ApiBareData(DeviceTokensSchema, { description: 'Device authorized - returns access and refresh tokens' })
  @ApiResponse({
    status: 400,
    description:
      'RFC 8628 error body `{ error, error_description }`, unchanged: `authorization_pending`, ' +
      '`slow_down`, `access_denied`, `expired_token`, `invalid_grant` or `invalid_request`. ' +
      'A request body without `deviceCode` is also 400, in the usual error envelope.',
  })
  async pollToken(
    @Body() body: DeviceTokenRequestDto,
  ): Promise<{ data: DeviceTokenResponseDto }> {
    const result = await this.deviceAuthService.pollForToken(body.deviceCode);

    return { data: result };
  }

  /**
   * GET /auth/device/activate
   * Get activation page information
   */
  @Get('activate')
  @UseGuards(JwtAuthGuard)
  @ApiSignedIn()
  @ApiOperation({
    summary: 'Get what the device activation page shows',
    description:
      'Returns information for the device activation page. ' +
      'If a code is provided, validates it and returns details.',
  })
  @ApiQuery({
    name: 'code',
    required: false,
    description: 'User verification code (optional)',
    example: 'ABCD-1234',
  })
  @ApiBareData(DeviceActivationSchema, { description: 'Activation information' })
  @ApiResponse({
    status: 400,
    description: 'Invalid or expired code',
  })
  @ApiResponse({
    status: 404,
    description: 'Code not found',
  })
  async getActivationInfo(
    @Query('code') code?: string,
  ): Promise<{ data: DeviceActivateResponseDto }> {
    const result = await this.deviceAuthService.getActivationInfo(code);

    return { data: result };
  }

  /**
   * POST /auth/device/authorize
   * Authorize or deny a device
   */
  @Post('authorize')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiSignedIn()
  @ApiOperation({
    summary: 'Approve or deny a device',
    description:
      'User authorizes or denies a device using the user code from the activation page.',
  })
  @ApiBareData(DeviceDecisionResultSchema, { description: 'Device authorization processed' })
  @ApiResponse({
    status: 400,
    description: 'Invalid or expired code',
  })
  @ApiResponse({
    status: 404,
    description: 'Code not found',
  })
  async authorizeDevice(
    @CurrentUser() user: RequestUser,
    @Body() body: DeviceAuthorizeRequestDto,
  ): Promise<{ data: DeviceAuthorizeResponseDto }> {
    const result = await this.deviceAuthService.authorizeDevice(
      user.id,
      body.userCode,
      body.approve,
    );

    return { data: result };
  }

  /**
   * GET /auth/device/sessions
   * List user's approved device sessions
   */
  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiSignedIn()
  @ApiOperation({
    summary: 'List your device sessions',
    description:
      "Returns a paginated list of the current user's device sessions: devices that hold a " +
      'live refresh token (status `approved`, `expiresAt` of that token) and codes approved ' +
      'but not yet exchanged for tokens.',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    description: 'Page number',
    example: 1,
  })
  @ApiQuery({
    name: 'pageSize',
    required: false,
    description: 'Items per page (default 10)',
    example: 10,
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    deprecated: true,
    description: 'Older name of `pageSize`, which wins when both are given',
  })
  @ApiBareData(DeviceSessionPageSchema, { description: 'List of device sessions' })
  async getSessions(
    @CurrentUser() user: RequestUser,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('limit') limit?: string,
  ): Promise<{ data: DeviceSessionsResponseDto }> {
    const pageNum = page ? parseInt(page, 10) : 1;
    const pageSizeNum = parseInt(pageSize || limit || '10', 10);

    const result = await this.deviceAuthService.getUserDeviceSessions(
      user.id,
      pageNum,
      pageSizeNum,
    );

    return { data: result };
  }

  /**
   * DELETE /auth/device/sessions/:id
   * Revoke a device session
   */
  @Delete('sessions/:id')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiSignedIn()
  @ApiOperation({
    summary: 'Revoke a device session',
    description:
      'Revokes a device session of the current user: the code becomes `denied` and every ' +
      'refresh token issued for it is revoked, so the device cannot refresh again (an access ' +
      'token it already holds lives until it expires). Audited `auth.device_session_revoked`.',
  })
  @ApiBareData(DeviceDecisionResultSchema, { description: 'Session revoked successfully' })
  @ApiResponse({
    status: 404,
    description: 'Session not found',
  })
  async revokeSession(
    @CurrentUser() user: RequestUser,
    @Param('id') sessionId: string,
  ): Promise<{ data: DeviceAuthorizeResponseDto }> {
    const result = await this.deviceAuthService.revokeDeviceSession(
      user.id,
      sessionId,
    );

    return { data: result };
  }
}
