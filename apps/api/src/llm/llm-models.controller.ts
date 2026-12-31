import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { TOKEN_BUDGET_429 } from '../ai-usage/token-budget.exception';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser, RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { toRequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { RequestBudget } from '../common/decorators/request-budget.decorator';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../openapi/api-tags';
import { ApiBareData } from '../openapi/response-schema';
import { AvailableModelsService } from './available-models.service';
import { CreateLlmModelDto, SetDefaultLlmModelDto, TestLlmModelDto, UpdateLlmModelDto } from './dto/llm-model.dto';
import { LlmModelsService } from './llm-models.service';
import { AvailableLlmModelsSchema, LlmModelListSchema, LlmModelSchema, LlmModelTestResultSchema, LlmProviderTestResultSchema } from './llm.responses';

const TEST_429 = `\`RATE_LIMITED\`: over 10 model tests per minute (\`details.retryAfterSeconds\`); ${TOKEN_BUDGET_429}`;
const TEST_TEXT =
  'The three checks of a provider test (connection, structured reply, function tool call), with this model and its step settings: ' +
  'the structured reply uses the `router` step, the tool call the `research_scope` step. `success` is the connection alone; a model passes with all three. ';

/** The registered models of a provider, for administrators (#1390). */
@ApiTag('LLM_PROVIDERS')
@Controller('llm/providers/:id/models')
export class LlmProviderModelsController {
  constructor(private readonly models: LlmModelsService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({ summary: 'List the models of an LLM provider' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(LlmModelListSchema, { description: 'The models, in order' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  async list(@Param('id', ParseUUIDPipe) id: string) {
    return { data: { models: await this.models.list(id) } };
  }

  @Post()
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({
    summary: 'Add a model to an LLM provider',
    description:
      'The model is off, unless it passed its test (`testToken`, or `test: true`) and no model is the default yet: then it is on and the default. ' +
      'With `test: true` a model that fails is stored too, off, with the result.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(LlmModelSchema, { status: 201, description: 'Model added' })
  @ApiResponse({ status: 400, description: 'Invalid model' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  @ApiResponse({ status: 409, description: '`MODEL_EXISTS`: the provider has a model with this name at the provider' })
  @ApiResponse({ status: 422, description: '`STEP_MODEL_UNKNOWN`: a step names a model that is not registered on this provider (`details.steps`)' })
  @ApiResponse({ status: 429, description: `With \`test\`: ${TEST_429}` })
  async create(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateLlmModelDto, @CurrentUser('id') userId: string) {
    return { data: await this.models.create(id, dto, userId) };
  }

  @Post('test')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({
    summary: 'Test a model that is not saved',
    description: `${TEST_TEXT}Stores nothing. When all three passed, the answer has a \`testToken\` to save the model with.`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(LlmModelTestResultSchema, { status: 201, description: 'Test result' })
  @ApiResponse({ status: 400, description: 'Invalid model, or the configuration of the provider cannot be read' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  @ApiResponse({ status: 422, description: '`STEP_MODEL_UNKNOWN`: a step names a model that is not registered on this provider (`details.steps`); nothing is tested' })
  @ApiResponse({ status: 429, description: TEST_429 })
  async testUnsaved(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TestLlmModelDto, @CurrentUser('id') userId: string) {
    return { data: await this.models.testUnsaved(id, dto, userId) };
  }

  @Patch(':modelId')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({
    summary: 'Update a model',
    description:
      'The name at the provider cannot be changed: add another model. Switching a model on needs a passed test of the model, its steps and ' +
      'the configuration of the provider as they are then: a stored one, a `testToken` or `test: true`. A model that is on stays on when its steps change, with `needsTest`.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'modelId', type: String, format: 'uuid' })
  @ApiBareData(LlmModelSchema, { description: 'Model updated' })
  @ApiResponse({ status: 400, description: 'Invalid change' })
  @ApiResponse({ status: 404, description: 'Provider or model not found' })
  @ApiResponse({
    status: 409,
    description:
      '`MODEL_NOT_TESTED`: switched on without a passed test (`details.checks` when the test ran in this request); nothing is changed. `MODEL_IS_DEFAULT`: the default model cannot be switched off',
  })
  @ApiResponse({ status: 422, description: '`STEP_MODEL_UNKNOWN`: a step names a model that is not registered on this provider (`details.steps`). A name the model has stored already may stay' })
  @ApiResponse({ status: 429, description: `With \`test\`: ${TEST_429}` })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('modelId', ParseUUIDPipe) modelId: string,
    @Body() dto: UpdateLlmModelDto,
    @CurrentUser('id') userId: string,
  ) {
    return { data: await this.models.update(id, modelId, dto, userId) };
  }

  @Delete(':modelId')
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_DELETE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a model' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'modelId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Model deleted' })
  @ApiResponse({ status: 404, description: 'Provider or model not found' })
  @ApiResponse({ status: 409, description: '`MODEL_IS_DEFAULT`, or `MODEL_USED_BY_STEPS`: a step of another model uses it (`details.models`)' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @Param('modelId', ParseUUIDPipe) modelId: string, @CurrentUser('id') userId: string) {
    await this.models.remove(id, modelId, userId);
  }

  @Post(':modelId/test')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({ summary: 'Test a model', description: `${TEST_TEXT}The result is stored on the model.` })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'modelId', type: String, format: 'uuid' })
  @ApiBareData(LlmProviderTestResultSchema, { status: 201, description: 'Test result' })
  @ApiResponse({ status: 400, description: 'The configuration of the provider cannot be read' })
  @ApiResponse({ status: 404, description: 'Provider or model not found' })
  @ApiResponse({ status: 429, description: TEST_429 })
  async test(@Param('id', ParseUUIDPipe) id: string, @Param('modelId', ParseUUIDPipe) modelId: string, @CurrentUser('id') userId: string) {
    return { data: await this.models.test(id, modelId, userId) };
  }
}

/** The models people may choose, and the default (#1390). */
@ApiTag('LLM_PROVIDERS')
@Controller('llm')
export class LlmModelsController {
  constructor(
    private readonly models: LlmModelsService,
    private readonly availableModels: AvailableModelsService,
  ) {}

  @Get('models')
  @Auth({ access: 'in-service' })
  @ApiOperation({
    summary: 'List the models you may use',
    description: 'Models that are on, of providers that are on, in order: the default one, those shared with you, a group of yours or everyone, and for an administrator all of them. ' +
      '`available` says whether a question of yours would be answered: it can be true with no model in the list, when a provider without a registered model answers. ' +
      '`webSearch` says whether a model can search the web, `defaultWebSearch` whether what answers a question without a model from the list can.',
  })
  @ApiBareData(AvailableLlmModelsSchema, { description: 'The models' })
  async available(@CurrentUser() user: RequestUser | AuthenticatedUser) {
    return { data: await this.availableModels.withWebSearch('permissions' in user ? user : toRequestUser(user)) };
  }

  @Put('default-model')
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE] })
  @ApiOperation({
    summary: 'Set the default model',
    description:
      'Its provider becomes the default provider in the same write. Everyone may use the default model. No grant changes: the previous default stays with those it is ' +
      'shared with (`GET /api/llm/models/:id/access`), and with administrators; anyone else loses it.',
  })
  @ApiBareData(LlmModelSchema, { description: 'The model, now the default' })
  @ApiResponse({ status: 400, description: 'Invalid model id' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: '`MODEL_NOT_TESTED`: the model or its provider is off, or it needs a passed test' })
  async setDefault(@Body() dto: SetDefaultLlmModelDto, @CurrentUser('id') userId: string) {
    return { data: await this.models.setDefault(dto.modelId, userId) };
  }
}
