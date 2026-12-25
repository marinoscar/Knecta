import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiParam } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { LlmProviderService } from './llm-provider.service';
import { LlmService } from './llm.service';
import { CreateLlmProviderDto } from './dto/create-llm-provider.dto';
import { UpdateLlmProviderDto } from './dto/update-llm-provider.dto';
import { ApiTag } from '../openapi/api-tags';
import { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { resolveDataAgentSettings } from '../common/schemas/settings.schema';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { PROVIDER_CHECK_MAX_OUTPUT_TOKENS, PROVIDER_CHECK_TIMEOUT_MS } from './provider-test';

const CHECK_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['passed', 'failed', 'skipped'] },
    message: { type: 'string', maxLength: 500 },
  },
};

@ApiTag('LLM_PROVIDERS')
@Controller('llm/providers')
export class LlmProvidersController {
  constructor(
    private readonly llmProviderService: LlmProviderService,
    private readonly llmService: LlmService,
    private readonly systemSettingsService: SystemSettingsService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_READ] })
  @ApiOperation({
    summary: 'List LLM providers',
    description: 'The enabled providers. The last test (`lastTest*`) is included for callers with `llm_providers:write`.',
  })
  @ApiResponse({ status: 200, description: 'List of LLM providers' })
  async list(@CurrentUser() user: RequestUser) {
    const providers = await this.llmProviderService.getEnabledProviders();
    if (!user.permissions.includes(PERMISSIONS.LLM_PROVIDERS_WRITE)) return { data: { providers } };
    const lastTests = await this.llmProviderService.getLastTests();
    return { data: { providers: providers.map((provider) => ({ ...provider, ...lastTests.get(provider.id) })) } };
  }

  @Post()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({ summary: 'Create an LLM provider' })
  @ApiResponse({ status: 201, description: 'Provider created' })
  @ApiResponse({ status: 400, description: 'Invalid configuration' })
  @ApiResponse({ status: 409, description: 'Provider type already exists' })
  async create(
    @Body() dto: CreateLlmProviderDto,
    @CurrentUser('id') userId: string,
  ) {
    const provider = await this.llmProviderService.create(dto, userId);
    return { data: provider };
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({ summary: 'Get an LLM provider' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Provider found' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  async getById(@Param('id', ParseUUIDPipe) id: string) {
    const provider = await this.llmProviderService.getById(id);
    return { data: provider };
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({ summary: 'Update an LLM provider' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Provider updated' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  @ApiResponse({ status: 400, description: 'Invalid configuration' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLlmProviderDto,
    @CurrentUser('id') userId: string,
  ) {
    const provider = await this.llmProviderService.update(id, dto, userId);
    return { data: provider };
  }

  @Delete(':id')
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_DELETE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete an LLM provider' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Provider deleted' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.llmProviderService.delete(id, userId);
  }

  @Post(':id/test')
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({
    summary: 'Test an LLM provider',
    description:
      'Checks the connection, a structured reply and a function tool call, at most 30 seconds each. ' +
      '`success` is the result of the connection alone. The other two use the model and effort the Data Agent would use.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({
    status: 201,
    description: 'Test result',
    schema: {
      type: 'object',
      properties: {
        data: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
            checks: {
              type: 'object',
              properties: { connection: CHECK_SCHEMA, structuredOutput: CHECK_SCHEMA, toolCalling: CHECK_SCHEMA },
            },
          },
        },
      },
    },
  })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  async test(@Param('id', ParseUUIDPipe) id: string) {
    const settings = await this.systemSettingsService.getSettings();
    const result = await this.llmProviderService.testProvider(id, (type, config) =>
      this.llmService.getProviderTestModels(type, config, settings.agentConfigs?.dataAgent?.[type], {
        timeoutMs: PROVIDER_CHECK_TIMEOUT_MS,
        maxOutputTokens: PROVIDER_CHECK_MAX_OUTPUT_TOKENS,
        reasoningSummary: resolveDataAgentSettings(settings.dataAgent).activity.reasoningSummary.enabled,
      }),
    );
    return { data: result };
  }
}
