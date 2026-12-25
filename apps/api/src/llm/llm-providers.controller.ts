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
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiParam } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { LlmProviderService } from './llm-provider.service';
import { LlmService } from './llm.service';
import { CreateLlmProviderDto } from './dto/create-llm-provider.dto';
import { UpdateLlmProviderDto } from './dto/update-llm-provider.dto';
import { ApiTag } from '../openapi/api-tags';
import { ApiBareData } from '../openapi/response-schema';
import { LlmProviderListSchema, LlmProviderSchema, LlmProviderTestResultSchema } from './llm.responses';
import { RequestBudget } from '../common/decorators/request-budget.decorator';

/** How long a provider may take to answer its test. */
const PROVIDER_TEST_TIMEOUT_MS = 40_000;

@ApiTag('LLM_PROVIDERS')
@Controller('llm/providers')
export class LlmProvidersController {
  constructor(
    private readonly llmProviderService: LlmProviderService,
    private readonly llmService: LlmService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_READ] })
  @ApiOperation({ summary: 'List LLM providers' })
  @ApiBareData(LlmProviderListSchema, { description: 'List of LLM providers' })
  async list() {
    const providers = await this.llmProviderService.getEnabledProviders();
    return { data: { providers } };
  }

  @Post()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({ summary: 'Create an LLM provider' })
  @ApiBareData(LlmProviderSchema, { status: 201, description: 'Provider created' })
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
  @ApiBareData(LlmProviderSchema, { description: 'Provider found' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  async getById(@Param('id', ParseUUIDPipe) id: string) {
    const provider = await this.llmProviderService.getById(id);
    return { data: provider };
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({ summary: 'Update an LLM provider' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(LlmProviderSchema, { description: 'Provider updated' })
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
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({ summary: 'Test an LLM provider' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(LlmProviderTestResultSchema, { status: 201, description: 'Test result' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  async test(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') _userId: string,
  ) {
    // Retrieve the decrypted config without persisting a test result yet
    const { type, config } = await this.llmProviderService.testProvider(id, {
      success: false,
      message: 'Test in progress',
    });

    try {
      // Use LlmService to create a model from the raw decrypted config
      const model = this.llmService.getChatModelFromConfig(type, config);
      // A provider that does not answer failed its test: said and stored before the budget of the request ends (#828)
      await model.invoke('Say "hello" in one word.', { signal: AbortSignal.timeout(PROVIDER_TEST_TIMEOUT_MS) });

      // Persist the successful result
      await this.llmProviderService.testProvider(id, {
        success: true,
        message: 'Connection successful',
      });

      return {
        data: { success: true, message: 'Connection successful' },
      };
    } catch (error: any) {
      const message =
        error.message?.substring(0, 500) || 'Connection failed';

      // Persist the failure result
      await this.llmProviderService.testProvider(id, {
        success: false,
        message,
      });

      return {
        data: { success: false, message },
      };
    }
  }
}
