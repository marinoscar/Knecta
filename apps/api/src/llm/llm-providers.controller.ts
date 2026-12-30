import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  ForbiddenException,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { z } from 'zod';
import { ApiOperation, ApiResponse, ApiParam } from '@nestjs/swagger';
import { TOKEN_BUDGET_429 } from '../ai-usage/token-budget.exception';
import { startAiUsage } from '../ai-usage/ai-usage-context';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { LlmProviderService } from './llm-provider.service';
import { LlmModelsService } from './llm-models.service';
import { LlmService, type LlmModelConfig } from './llm.service';
import { ListLlmProvidersQueryDto } from './dto/llm-model.dto';
import { CreateLlmProviderDto } from './dto/create-llm-provider.dto';
import { TestLlmProviderDto } from './dto/test-llm-provider.dto';
import { UpdateLlmProviderDto } from './dto/update-llm-provider.dto';
import { registeredModelConfig } from './phase-request';
import type { ProviderType } from './types/provider-config.types';
import { ApiTag } from '../openapi/api-tags';
import { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { resolveDataAgentSettings } from '../common/schemas/settings.schema';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { PROVIDER_CHECK_MAX_OUTPUT_TOKENS, PROVIDER_CHECK_TIMEOUT_MS } from './provider-test';
import { ApiBareData } from '../openapi/response-schema';
import { LlmProviderListSchema, LlmProviderSchema, LlmProvidersWithModelsSchema, LlmProviderTestResultSchema } from './llm.responses';
import { RequestBudget } from '../common/decorators/request-budget.decorator';

@ApiTag('LLM_PROVIDERS')
@Controller('llm/providers')
export class LlmProvidersController {
  constructor(
    private readonly llmProviderService: LlmProviderService,
    private readonly llmService: LlmService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly llmModelsService: LlmModelsService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_READ] })
  @ApiOperation({
    summary: 'List LLM providers',
    description:
      'The enabled providers. The name at the provider (`model`) and the last test (`lastTest*`) are included for callers with `llm_providers:write`: ' +
      'others choose a model from `GET /llm/models`, which lists only those they may use. ' +
      'With `scope=all`, which needs `llm_providers:write`: every provider, disabled ones too, as the route of one provider answers it, with its models.',
  })
  @ApiBareData(z.union([LlmProviderListSchema, LlmProvidersWithModelsSchema]), { description: 'List of LLM providers' })
  @ApiResponse({ status: 403, description: '`scope=all` without `llm_providers:write`, or insufficient permissions' })
  async list(@Query() { scope }: ListLlmProvidersQueryDto, @CurrentUser() user: RequestUser) {
    if (scope === 'all') {
      if (!user.permissions.includes(PERMISSIONS.LLM_PROVIDERS_WRITE)) throw new ForbiddenException('Insufficient permissions');
      return { data: { providers: await this.llmModelsService.providersWithModels() } };
    }
    const providers = await this.llmProviderService.getEnabledProviders();
    // The name at the provider can be that of a model the caller was not given (#1392)
    if (!user.permissions.includes(PERMISSIONS.LLM_PROVIDERS_WRITE)) return { data: { providers: providers.map(({ model: _model, ...provider }) => provider) } };
    const lastTests = await this.llmProviderService.getLastTests();
    return { data: { providers: providers.map((provider) => ({ ...provider, ...lastTests.get(provider.id) })) } };
  }

  @Post()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({
    summary: 'Create an LLM provider',
    description:
      'Registers `firstModel`, else the model that `config` names, if any: a provider may have no model. ' +
      'When no model is the default yet, that one is on and the default at once; otherwise it is off until it passes its test.',
  })
  @ApiBareData(LlmProviderSchema, { status: 201, description: 'Provider created' })
  @ApiResponse({ status: 400, description: 'Invalid configuration' })
  @ApiResponse({
    status: 409,
    description: '`PROVIDER_NAME_TAKEN`: another provider has this name (upper and lower case are the same); `MODEL_NOT_TESTED`: `isDefault` while another model is the default',
  })
  async create(
    @Body() dto: CreateLlmProviderDto,
    @CurrentUser('id') userId: string,
  ) {
    const provider = await this.llmProviderService.create(dto, userId);
    return { data: provider };
  }

  @Post('test')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({
    summary: 'Test LLM provider settings before saving them',
    description:
      'The checks of a stored provider, on the settings in the body. Nothing is stored. ' +
      'For `openai_compatible` without `model`, only the list of models of the server is read (`GET <baseUrl>/models`): the other two checks are `skipped`. ' +
      'With `providerId`, a secret sent as `********` or left out is the stored one, as long as the address is the stored one.',
  })
  @ApiBareData(LlmProviderTestResultSchema, { status: 201, description: 'Test result' })
  @ApiResponse({ status: 400, description: 'Invalid settings, a masked secret with no stored value, or another address than the stored one without the secrets' })
  @ApiResponse({ status: 404, description: 'No provider with this `providerId`' })
  @ApiResponse({ status: 429, description: TOKEN_BUDGET_429 })
  async testSettings(@Body() dto: TestLlmProviderDto, @CurrentUser('id') userId: string) {
    const settings = await this.systemSettingsService.getSettings();
    const run = () =>
      this.llmProviderService.testSettings(dto, (type, config) => {
        const agentConfig = settings.agentConfigs?.dataAgent?.[type];
        // The effort and temperature of the Data Agent, but the model under test, not one its settings name
        return this.testModels(type, config, dto.model ? registeredModelConfig(null, agentConfig) : agentConfig, settings);
      });
    // Reading the list of models calls no model
    if (dto.type === 'openai_compatible' && !dto.model) return { data: await run() };
    return { data: await startAiUsage({ userId, feature: 'provider_test', sourceType: 'llm_provider', sourceId: dto.providerId }, run) };
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({ summary: 'Get an LLM provider' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(LlmProviderSchema, { description: 'Provider found' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  async getById(@Param('id', ParseUUIDPipe) id: string) {
    const provider = await this.llmProviderService.getById(id);
    return { data: provider };
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({
    summary: 'Update an LLM provider',
    description: 'A changed configuration marks the models of the provider as `needsTest`; those that are on go on working.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(LlmProviderSchema, { description: 'Provider updated' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  @ApiResponse({ status: 400, description: 'Invalid configuration' })
  @ApiResponse({
    status: 409,
    description:
      '`PROVIDER_NAME_TAKEN`: another provider has this name (upper and lower case are the same); ' +
      '`MODEL_IS_DEFAULT`: `enabled` or `isDefault` is false and the provider has the default model; ' +
      '`MODEL_NOT_TESTED`: `isDefault` is true and the provider has no model that is on and passed its test',
  })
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
  @ApiResponse({ status: 204, description: 'Provider deleted, with its models' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  @ApiResponse({ status: 409, description: '`MODEL_IS_DEFAULT`: the provider has the default model' })
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.llmProviderService.delete(id, userId);
  }

  @Post(':id/test')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({
    summary: 'Test an LLM provider',
    description:
      'Checks the connection, a structured reply and a function tool call, at most 30 seconds each and 45 seconds in all. ' +
      'A check for which the 45 seconds were not enough is `skipped`, never `passed`. ' +
      '`success` is the result of the connection alone. The other two use the model and effort the Data Agent would use.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(LlmProviderTestResultSchema, { status: 201, description: 'Test result' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  @ApiResponse({ status: 429, description: TOKEN_BUDGET_429 })
  async test(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') userId: string) {
    const settings = await this.systemSettingsService.getSettings();
    const result = await startAiUsage({ userId, feature: 'provider_test', sourceType: 'llm_provider', sourceId: id }, () =>
      this.llmProviderService.testProvider(id, (type, config) =>
        this.testModels(type, config, settings.agentConfigs?.dataAgent?.[type], settings),
      ),
    );
    return { data: result };
  }

  private testModels(
    type: ProviderType,
    config: Record<string, unknown>,
    agentConfig: LlmModelConfig | undefined,
    settings: Awaited<ReturnType<SystemSettingsService['getSettings']>>,
  ) {
    return this.llmService.getProviderTestModels(type, config, agentConfig, {
      timeoutMs: PROVIDER_CHECK_TIMEOUT_MS,
      maxOutputTokens: PROVIDER_CHECK_MAX_OUTPUT_TOKENS,
      reasoningSummary: resolveDataAgentSettings(settings.dataAgent).activity.reasoningSummary.enabled,
    });
  }
}
