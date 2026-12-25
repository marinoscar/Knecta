import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
} from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CreatePatDto } from './dto/create-pat.dto';
import { PatService } from './pat.service';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { AccessTokenSchema, CreatedAccessTokenSchema } from './pat.responses';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';

/**
 * Personal Access Tokens: any signed-in user manages their own tokens.
 */
@ApiTag('PERSONAL_ACCESS_TOKENS')
@Controller('pat')
@Auth()
export class PatController {
  constructor(private readonly patService: PatService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a personal access token',
    description:
      'Returns the raw token once. Only its SHA-256 hash is stored; it cannot be shown again. ' +
      'Use it as `Authorization: Bearer pat_…` on the web API. It is not accepted on the MCP endpoint or for OAuth consent.',
  })
  @ApiData(CreatedAccessTokenSchema, { status: 201, description: 'Token created' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  async create(@CurrentUser('id') userId: string, @Body() dto: CreatePatDto) {
    return this.patService.createToken(userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List your personal access tokens', description: 'Newest first. Never returns a token or its hash.' })
  @ApiData(AccessTokenSchema.array(), { description: 'Token list' })
  async list(@CurrentUser('id') userId: string) {
    return this.patService.listTokens(userId);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke a personal access token' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiNoContentResponse({ description: 'Token revoked' })
  @ApiNotFoundResponse({ description: 'Unknown token, not yours, or already revoked' })
  async revoke(@CurrentUser('id') userId: string, @Param('id', ParseUUIDPipe) id: string) {
    await this.patService.revokeToken(userId, id);
  }

  @Delete(':id/permanent')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a revoked or expired personal access token', description: 'The token cannot be restored.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiNoContentResponse({ description: 'Token deleted' })
  @ApiNotFoundResponse({ description: 'Unknown token or not yours' })
  @ApiConflictResponse({ description: 'Token is still active; revoke it first' })
  async remove(@CurrentUser('id') userId: string, @Param('id', ParseUUIDPipe) id: string) {
    await this.patService.deleteToken(userId, id);
  }
}
