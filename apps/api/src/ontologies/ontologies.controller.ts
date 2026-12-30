import {
  Controller,
  Get,
  Post,
  Delete,
  Patch,
  Put,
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
  ApiBody,
} from '@nestjs/swagger';

import { TOKEN_BUDGET_429 } from '../ai-usage/token-budget.exception';
import { OntologiesService, type OntologyView } from './ontologies.service';
import { withVisibleModel, withVisibleModels } from './semantic-model-visibility';
import { AccessService } from '../access/access.service';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { RequestBudget } from '../common/decorators/request-budget.decorator';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { ConnectSemanticModelDto } from './dto/connect-semantic-model.dto';
import { CreateOntologyDto } from './dto/create-ontology.dto';
import { OntologyQueryDto } from './dto/ontology-query.dto';
import { UpdateOntologyDto } from './dto/update-ontology.dto';
import { ValueIndexService } from './value-index/value-index.service';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { OntologyGraphSchema, OntologyPageSchema, OntologyRdfSchema, OntologySchema, ValueIndexStatusSchema } from './ontologies.responses';

@ApiTag('ONTOLOGIES')
@Controller('ontologies')
export class OntologiesController {
  constructor(
    private readonly service: OntologiesService,
    private readonly valueIndexService: ValueIndexService,
    private readonly access: AccessService,
  ) {}

  /** An ontology as this person may see it: with their `access`, and its semantic model named only when they may use that. */
  private async answer(user: RequestUser, ontology: OntologyView) {
    return this.access.withAccess(user, 'ontology', await withVisibleModel(this.access, user, ontology));
  }

  @Get()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: 'in-service' })
  @ApiOperation({ summary: 'List ontologies', description: 'Those you have access to.' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, enum: ['creating', 'ready', 'failed', 'deleting'] })
  @ApiQuery({
    name: 'dataAgentEnabled',
    required: false,
    enum: ['true', 'false'],
    description: 'Filter by "Available in the Data Agent"',
  })
  @ApiQuery({ name: 'sortBy', required: false, enum: ['name', 'status', 'createdAt', 'updatedAt'] })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'] })
  @ApiData(OntologyPageSchema, { description: 'Paginated list of ontologies, each with its latest build' })
  async list(@Query() query: OntologyQueryDto, @CurrentUser() user: RequestUser) {
    const page = await this.service.list(query, this.access.where(user, 'ontology'));
    return this.access.withAccessPage(user, 'ontology', { ...page, items: await withVisibleModels(this.access, user, page.items) });
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get an ontology' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(OntologySchema, { description: 'Ontology found, with its latest build' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async getById(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.answer(user, await this.service.getById(id));
  }

  @Post()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: 'in-service' })
  @ApiOperation({
    summary: 'Create an ontology',
    description:
      'From a semantic model, or without one (no `semanticModelId`): then it is ready at once with nothing to build, holds business concepts only, and the Data Agent explains its terms and says what has no data yet. With one, it checks the semantic model, creates the ontology and answers at once with status "creating". The graph, its embeddings and the business concepts are built in the background, in five steps: poll GET /api/ontologies/{id} until the status is "ready" or "failed" (errorMessage says why). `build` holds the progress and the outcome: a "ready" ontology whose build is "partial" lacks what the failed step would have made. The value index follows in its own background job. An ontology still "creating" when the API restarts is marked "failed".',
  })
  @ApiData(OntologySchema, { status: 201, description: 'Ontology created in status "creating"; the build continues in the background. Without a semantic model: status "ready", `build` null' })
  @ApiResponse({ status: 400, description: 'Invalid request data, or the semantic model is not ready or has no data' })
  @ApiResponse({ status: 404, description: 'Semantic model not found, or no access to it: it needs the level `use`' })
  @ApiResponse({ status: 429, description: TOKEN_BUDGET_429 })
  async create(
    @Body() dto: CreateOntologyDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.answer(user, await this.service.createInBackground(dto, user));
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Switch an ontology on or off for the Data Agent',
    description:
      'Sets "Available in the Data Agent". When off, the ontology is not offered for new chats, sending a message on its chats is refused with 409 ONTOLOGY_NOT_AVAILABLE, and MCP treats it as unknown; existing chats stay readable and share links keep working. Requires ontologies:write. Audited as ontology.data_agent_availability_changed.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['dataAgentEnabled'],
      properties: { dataAgentEnabled: { type: 'boolean' } },
      additionalProperties: false,
    },
  })
  @ApiData(OntologySchema, { description: 'Ontology updated' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'ONTOLOGY_DELETING: the ontology is being deleted' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOntologyDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.answer(user, await this.service.update(id, dto, user.id));
  }

  @Delete(':id')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_DELETE], access: { type: 'ontology', level: 'owner', param: 'id' } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Delete an ontology in the background',
    description:
      'Takes the ontology out of use, answers at once with status "deleting" and its `deletion`, and deletes the graph, the business concepts, the chats of every user and the rest in five steps; poll GET /api/ontologies/{id} until it answers 404. It cannot be stopped or undone. A step that fails is tried again, then the deletion is "stopped" and can be continued. The semantic model stays. Requires ontologies:delete. Audited as ontology.deletion_started, and ontology.deleted when it ends.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(OntologySchema, { status: 202, description: 'Deletion started; status is deleting' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:delete' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({
    status: 409,
    description: 'ONTOLOGY_BUILDING: a build of the ontology is running; nothing is deleted. ONTOLOGY_DELETING: it is being deleted already',
  })
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.answer(user, await this.service.delete(id, user.id));
  }

  @Post(':id/deletion/continue')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_DELETE], access: { type: 'ontology', level: 'owner', param: 'id' } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Continue a deletion that stopped',
    description:
      'Goes on in the background at the first step that is not done, and answers at once with the ontology and its `deletion`. Anyone with ontologies:delete may continue it. Audited as ontology.deletion_continued.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(OntologySchema, { status: 202, description: 'Deletion continued; status is deleting' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:delete' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or it is not being deleted' })
  @ApiResponse({ status: 409, description: 'DELETION_RUNNING: the deletion is running' })
  async continueDeletion(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.answer(user, await this.service.continueDeletion(id, user.id));
  }

  @Put(':id/semantic-model')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE, PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Set the semantic model of an ontology that has none',
    description:
      'For an ontology with business concepts only. Sets its semantic model, starts the build of its graph in the background and answers at once with the ontology in `creating` and its `build`, as a rebuild does; poll GET /api/ontologies/:id. No concept, relationship or mapping is changed; an ontology without any concept gets the drafts a creation makes. A build that fails leaves the ontology `failed` with the model connected: continue with POST /api/ontologies/:id/build/retry. The model must be ready and have a document. It cannot be changed or removed afterwards. `dataAgentEnabled` stays as it was. Recorded in the change history of the business layer as `data_connected`, which raises the layer version by one, and audited as ontology.semantic_model_connected. Then ask for matches with POST /api/ontologies/:id/business/mapping-suggestions.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(OntologySchema, { status: 202, description: 'Model connected and build started; status is creating' })
  @ApiResponse({ status: 400, description: 'The semantic model is not ready or empty' })
  @ApiResponse({ status: 404, description: 'Ontology or semantic model not found, or no access to it: the semantic model needs the level `use`' })
  @ApiResponse({
    status: 409,
    description:
      'ONTOLOGY_HAS_SEMANTIC_MODEL: it has one already. ONTOLOGY_BUILDING: a build of it is running. ONTOLOGY_DELETING: it is being deleted. SEMANTIC_MODEL_DELETING: the semantic model is being deleted. CONFLICT with details.reason concurrent_write: the business model was changed at the same moment; nothing is stored, try again',
  })
  @ApiResponse({ status: 429, description: TOKEN_BUDGET_429 })
  async connectSemanticModel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConnectSemanticModelDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.answer(user, await this.service.connectSemanticModel(id, dto.semanticModelId, user));
  }

  @Post(':id/rebuild')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Rebuild an ontology from its semantic model',
    description:
      'Starts the rebuild in the background and answers at once with the ontology in `creating` and its `build`; poll GET /api/ontologies/:id. The rebuild deletes the Neo4j graph and reloads it from the linked semantic model (datasets, fields, relationships, metrics and model context), regenerates embeddings, then checks the business concepts and projects them again; no concept is changed, and an ontology without any gets the ones a creation makes. When it ends the status is "ready" or "failed", and `build.report` names the verified queries it disabled and the concepts whose table or field is gone. Chats and preferences are kept. Requires ontologies:write. Audited as ontology.rebuilt.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(OntologySchema, { status: 202, description: 'Rebuild started; status is creating' })
  @ApiResponse({ status: 400, description: 'Linked semantic model missing, not ready or empty' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'ONTOLOGY_BUILDING: a create, a rebuild or a retry of the ontology is running. ONTOLOGY_DELETING: it is being deleted. ONTOLOGY_NO_SEMANTIC_MODEL: it has business concepts only' })
  @ApiResponse({ status: 429, description: TOKEN_BUDGET_429 })
  async rebuild(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.answer(user, await this.service.rebuildInBackground(id, user.id));
  }

  @Post(':id/build/retry')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Retry the last build from its first failed step',
    description:
      'Continues a build that failed or lost a part, in the background, and answers at once with the ontology and its `build` (kind "retry"); poll GET /api/ontologies/:id. A "failed" ontology is rebuilt from step 1 and is "creating" meanwhile. A "ready" one (build "partial") runs only the first failed step and the later ones that are not done: it stays "ready" and usable. Requires ontologies:write. Audited as ontology.build_retried.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(OntologySchema, { status: 202, description: 'Retry started; status is creating or ready' })
  @ApiResponse({ status: 400, description: 'Linked semantic model missing, not ready or empty' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({
    status: 409,
    description: 'ONTOLOGY_BUILDING: a build of the ontology is running. NOTHING_TO_RETRY: no step of the last build failed. ONTOLOGY_DELETING: it is being deleted. ONTOLOGY_NO_SEMANTIC_MODEL: it has business concepts only',
  })
  @ApiResponse({ status: 429, description: TOKEN_BUDGET_429 })
  async retryBuild(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.answer(user, await this.service.retryBuild(id, user.id));
  }

  @Get(':id/values')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get the status of the value index',
    description:
      'Whether the value index is on, the last refresh with its progress and outcome (`refresh`, also when another API process runs it), the last refresh time and, per text field, whether it is indexed (with its distinct count) or why it was skipped. For a time field, `hasRange` says whether the dates it covers are stored and `rangeRefreshedAt` when they were read. Never returns the stored values or dates. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ValueIndexStatusSchema, { description: 'Value index status' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async getValueIndexStatus(@Param('id', ParseUUIDPipe) id: string) {
    return this.valueIndexService.getStatus(id);
  }

  @Post(':id/values/refresh')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Refresh the value index',
    description:
      'Starts a background job that reads the distinct values of low-cardinality text fields, and the earliest and latest date of each time field, from the warehouse (read-only) and stores them for the Data Agent. Returns the status with state "running"; poll GET /api/ontologies/:id/values. Requires ontologies:write.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ValueIndexStatusSchema, { status: 202, description: 'Refresh started' })
  @ApiResponse({ status: 400, description: 'Value index switched off, or ontology not ready' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'VALUE_INDEX_REFRESHING: a refresh is already running. ONTOLOGY_DELETING: the ontology is being deleted. ONTOLOGY_NO_SEMANTIC_MODEL: the ontology has business concepts only' })
  async refreshValueIndex(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') userId: string) {
    return this.valueIndexService.refresh(id, userId);
  }

  @Get(':id/graph')
  @ApiTag('ONTOLOGY_GRAPH')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get the whole data graph',
    description:
      'Dataset, Field and Metric nodes and their edges with their stored properties, except embedding vectors, which never leave the API.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(OntologyGraphSchema, { description: 'Graph data retrieved' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async getGraph(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getGraph(id);
  }

  @Get(':id/rdf')
  @ApiTag('ONTOLOGY_GRAPH')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Export the data graph as RDF Turtle' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(OntologyRdfSchema, { description: 'RDF Turtle exported' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 400, description: 'Ontology not ready for export' })
  async exportRdf(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.exportRdf(id);
  }
}
