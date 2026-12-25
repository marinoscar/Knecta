import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Query,
  Body,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';

import { AllowlistService } from './allowlist.service';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { AddEmailDto } from './dto/add-email.dto';
import { AllowlistQueryDto } from './dto/allowlist-query.dto';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { AllowlistEntrySchema, AllowlistPageSchema } from './allowlist.responses';

@ApiTag('ALLOWLIST')
@Controller('allowlist')
export class AllowlistController {
  constructor(private readonly allowlistService: AllowlistService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.ALLOWLIST_READ] })
  @ApiOperation({ summary: 'List allowlisted emails' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, enum: ['all', 'pending', 'claimed'] })
  @ApiQuery({ name: 'sortBy', required: false, enum: ['email', 'addedAt', 'claimedAt'] })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'] })
  @ApiData(AllowlistPageSchema, { description: 'Paginated allowlist' })
  async listAllowedEmails(@Query() query: AllowlistQueryDto) {
    return this.allowlistService.listAllowedEmails(query);
  }

  @Post()
  @Auth({ permissions: [PERMISSIONS.ALLOWLIST_WRITE] })
  @ApiOperation({ summary: 'Add an email to the allowlist' })
  @ApiData(AllowlistEntrySchema, { status: 201, description: 'Email added to allowlist' })
  @ApiResponse({ status: 409, description: 'Email already in allowlist' })
  async addEmail(
    @Body() dto: AddEmailDto,
    @CurrentUser('id') adminUserId: string,
  ) {
    return this.allowlistService.addEmail(dto, adminUserId);
  }

  @Delete(':id')
  @Auth({ permissions: [PERMISSIONS.ALLOWLIST_WRITE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove an email from the allowlist' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Email removed from allowlist' })
  @ApiResponse({ status: 404, description: 'Allowlist entry not found' })
  @ApiResponse({ status: 400, description: 'Cannot remove claimed entry' })
  async removeEmail(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') adminUserId: string,
  ) {
    await this.allowlistService.removeEmail(id, adminUserId);
  }
}
