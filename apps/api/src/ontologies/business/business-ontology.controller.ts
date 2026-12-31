import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Res,
  UseInterceptors,
  Req,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { TOKEN_BUDGET_429 } from '../../ai-usage/token-budget.exception';
import { validate } from 'nestjs-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AccessService } from '../../access/access.service';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { PersonActor } from '../../access/access-actor';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { BusinessOntologyService, parseIfMatch } from './business-ontology.service';
import { BusinessOntologyReadService, businessExportFileName, fileStem, serializeDocument } from './business-ontology-read.service';
import { withVisibleModels } from '../semantic-model-visibility';
import { ontologyStarter } from './ontology-starter';
import { BusinessSeedService } from './business-seed.service';
import { BusinessSlicesService } from './business-slices.service';
import { ConceptAttributesQueryDto, HierarchyQueryDto, ListConceptsQueryDto, NeighbourhoodQueryDto } from './dto/business-slices.dto';
import { BusinessUsageInterceptor } from './business-usage.interceptor';
import { BusinessSearchService } from './business-search.service';
import { BusinessSearchQueryDto } from './dto/business-search.dto';
import { DomainSuggestionService } from './domain-suggestion.service';
import { MappingSuggestionService } from './mapping-suggestions/mapping-suggestion.service';
import {
  ApplyMappingsDto,
  SuggestMappingsDto,
  SuggestBusinessDomainsDto,
  suggestBusinessDomainsSchema,
  AddDomainDto,
  AssignDomainDto,
  DescribeDomainDto,
  ComposeConceptDto,
  RemoveDomainDto,
  RenameDomainDto,
  RestoreBusinessElementDto,
  RestoreBusinessLayerDto,
  ExportBusinessQueryDto,
  ExportConceptQueryDto,
  StarterOntologyQueryDto,
  ImportBusinessDto, OntologyFileImportDto,
  SeedBusinessDto,
  ValidateBusinessDto,
} from './dto/business.dto';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData, ApiDownload, openObject } from '../../openapi/response-schema';
import { ApplyMappingsResultSchema, BusinessDomainsSchema, BusinessImportResultSchema, BusinessModelSummarySchema, BusinessNeighbourhoodSchema, BusinessOverviewSchema, BusinessSearchPageSchema, BusinessSeedResultSchema, BusinessSummarySchema, BusinessValidationSchema, ComposeResultSchema, ComposedConceptSchema, ConceptAttributesListSchema, ConceptDetailSchema, ConceptListPageSchema, ConceptMappingDetailSchema, ConceptMappingWriteResultSchema, ConceptReplaceResultSchema, ConceptWriteResultSchema, DomainSuggestionResultSchema, DomainWriteResultSchema, HierarchyRowSchema, MappingSuggestionPageSchema } from './business.responses';
import { ElementRestoreSchema, WholeRestoreSchema } from '../../change-history/history.responses';
import { ParseVersionPipe } from '../../change-history/history-query';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';
import { ExcelJobKindQueryDto } from '../../excel-jobs/excel-job-kind.dto';
import { ExcelJobSchema, ExcelJobStartedSchema } from '../../excel-jobs/excel-jobs.responses';
import { sendWorkbook, XLSX_CONTENT_TYPE } from '../../excel-jobs/workbook-download';
import { OntologyExcelService } from './excel/ontology-excel.service';
import { OntologyExcelImportService } from './excel/ontology-excel-import.service';
import type { ImportOntologyWorkbook } from './excel/ontology-workbook-write';
import { AcceptsLargeBody } from '../../common/body-limit/large-body';
import { readWorkbookUpload, WORKBOOK_UPLOAD_SCHEMA } from '../../excel-jobs/workbook-upload';
import { DOCUMENT_UPLOAD_SCHEMA, readDocumentUpload } from './document/document-upload';
import { OntologyDocumentImportService } from './document/ontology-document-import.service';
import type { ImportOntologyDocument } from './document/ontology-document-write';
import type { MaySeeSemanticModel } from './here-model';

const EXCEL_JOB_DESCRIPTION =
  '{ jobId, kind, progress, report, file }. Steps of an export: read_content, write_workbook, store_file. ' +
  'Codes: workbook_too_complex, workbook_process_stopped, workbook_too_slow, subject_deleting, interrupted, internal';
const NO_EXCEL_JOB = 'EXCEL_JOB_NOT_FOUND: no such job of yours on this ontology';

const CONCEPT_BODY = {
  description:
    'An Ossie concept (OntologyComponent, draft 0.3.0.dev0): name, type (EntityType | ValueType), description, extends, identify_by, derived_by, requires, iri, annotations (knecta:domain, knecta:display_name, knecta:synonyms; unknown keys kept), relationships [{ name, roles, multiplicity, verbalizes, ... }].',
  schema: { type: 'object', additionalProperties: true },
};

const PROBLEMS_422 = {
  status: 422,
  description:
    'The resulting business model has errors: details.problems = [{ severity, code, message, path (JSON pointer), document, suggestion?, concept?, conceptPath? }]',
};

const COMPOSE_BODY =
  'The body is { displayName, domain?, description?, synonyms, attributes: [{ name?, displayName, valueKind, description?, identifier? }], relationships: [{ name?, verb, concept, createIfMissing?, description? }] }. valueKind is text, integer, decimal, boolean, date or datetime. A relationship reads as a sentence: this concept, the verb, the other concept; createIfMissing creates the other one by name only.';
const COMPOSE_HEADER = { name: 'If-Match', description: 'The layer version, e.g. "7"; "0" before the first concept', required: true };
const COMPOSE_409 = { status: 409, description: 'The layer changed since it was read; ONTOLOGY_DELETING' };
const COMPOSE_422 = {
  status: 422,
  description:
    'Nothing was saved: details.problems = [{ severity, code, message, path, document, suggestion?, concept?, conceptPath? }]. path is the place in the body, such as attributes[2].displayName, or empty when it cannot be told',
};

const RESTORE_HEADER = { name: 'If-Match', description: 'The layer version, e.g. "7". Required to restore; optional on a dry run, which is 409 when it is stale.', required: false };
const RESTORE_404 = 'Ontology not found, or HISTORY_VERSION_NOT_FOUND: the version was never recorded, or retention removed it';
const RESTORE_409 = 'the layer changed since it was read; ONTOLOGY_BUILDING, ONTOLOGY_DELETING; HISTORY_UNREADABLE: that version cannot be rebuilt exactly';
const RESTORE_422 = 'RESTORE_INVALID: the business model would have errors, in details.problems';

function etag(version: number): string {
  return `"${version}"`;
}

/**
 * The business layer of an ontology (epic #202, BO.4): concepts, their
 * relationships and mappings, in the Apache Ossie ontology and mapping
 * shapes (draft 0.3.0.dev0).
 *
 * The only place a person creates or changes a concept, a relationship or a
 * mapping: a signed-in user's request (web JWT or personal access token) with
 * `ontologies:write`. Reads need `ontologies:read`. No agent, MCP tool or job
 * calls the write methods (apps/api/test/architecture/business-ontology.spec.ts).
 */
@ApiTag('BUSINESS_CONCEPTS')
@Controller('ontologies/:id/business')
@UseInterceptors(BusinessUsageInterceptor)
export class BusinessOntologyController {
  constructor(
    private readonly service: BusinessOntologyService,
    private readonly reader: BusinessOntologyReadService,
    private readonly seeder: BusinessSeedService,
    private readonly slices: BusinessSlicesService,
  ) {}

  // Injected as a property, as the search is
  @Inject(AccessService) private readonly access!: AccessService;

  /** Whether the person may use a semantic model, for what a file or a report may name. */
  private maySeeSemanticModel(user: PersonActor): MaySeeSemanticModel {
    return async (modelId) => (await this.access.levelOf(user, 'semantic_model', modelId)) !== null;
  }

  @Get()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get the business model record',
    description:
      'Name, description, ai_context, prefixes, rules, annotations, the layer version, counts (concepts, entity and value types, relationships, mappings) and projectionStale (a failed Neo4j projection refresh, retried by this read). Before the first write, exists is false, version 0 and every count 0.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(BusinessModelSummarySchema, { description: 'The business model record' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async getModel(@Param('id', ParseUUIDPipe) id: string) {
    return this.reader.getModel(id);
  }

  @Post('concepts')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Create a concept',
    description:
      'Adds an Ossie concept. The whole resulting model is validated: 422 with problems on any error; warnings come back with the 201. Audited as ontology.concept_created (ids, name and counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody(CONCEPT_BODY)
  @ApiData(ConceptWriteResultSchema, { status: 201, description: '{ concept, warnings, layerVersion }; ETag is the concept version' })
  @ApiResponse({ status: 409, description: 'A concept with this name exists' })
  @ApiResponse(PROBLEMS_422)
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async createConcept(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const result = await this.service.createConcept(id, body, userId);
    res.header('ETag', etag(result.concept.version));
    return result;
  }

  @Post('concepts/compose')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Create a concept from a form',
    description: `Adds a concept with its attributes and relationships in one write, so one version of the change history. ${COMPOSE_BODY} The technical names are made from the names given. Audited as ontology.concept_created (names and counts only).`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader(COMPOSE_HEADER)
  @ApiData(ComposeResultSchema, { status: 201, description: 'The concept as saved; ETag is the layer version' })
  @ApiResponse(COMPOSE_409)
  @ApiResponse(COMPOSE_422)
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async composeConcept(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ComposeConceptDto,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
    @Headers('if-match') ifMatch?: string,
  ) {
    const result = await this.service.composeConcept(id, dto, parseIfMatch(ifMatch), userId);
    res.header('ETag', etag(result.layerVersion));
    return result;
  }

  @Get('concepts/:name/compose')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get a concept as a form',
    description:
      'An entity concept as a person writes it: names, attributes with their kind of value, and relationships in words. notShown says what else the concept has, such as rules or a hierarchy, which an edit keeps. The technical names in attributes and relationships tell an edit what is kept.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiData(ComposedConceptSchema, { description: 'The concept; ETag is the layer version' })
  @ApiResponse({ status: 422, description: 'The name is that of a value type, not of a concept with attributes' })
  @ApiResponse({ status: 404, description: 'Ontology or concept not found' })
  async getComposedConcept(@Param('id', ParseUUIDPipe) id: string, @Param('name') name: string, @Res({ passthrough: true }) res: FastifyReply) {
    const concept = await this.reader.getComposedConcept(id, name);
    res.header('ETag', etag(concept.layerVersion));
    return concept;
  }

  @Put('concepts/:name/compose')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Update a concept from a form',
    description: `Changes a concept, its attributes and its relationships in one write, so one version of the change history. ${COMPOSE_BODY} An entry with the name the GET gave is that attribute or relationship; one without a name is new; one that is left out is removed, with its link to data. A new display name can give the concept a new technical name, and every reference follows it. What notShown lists stays as it is, as does all the data mapping of what is kept. A body that changes nothing writes nothing. Audited as ontology.concept_updated (names and counts only).`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiHeader(COMPOSE_HEADER)
  @ApiData(ComposeResultSchema, { description: 'The concept as saved, under its new name when it was renamed; ETag is the layer version' })
  @ApiResponse(COMPOSE_409)
  @ApiResponse(COMPOSE_422)
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 404, description: 'Ontology or concept not found' })
  async recomposeConcept(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name') name: string,
    @Body() dto: ComposeConceptDto,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
    @Headers('if-match') ifMatch?: string,
  ) {
    const result = await this.service.recomposeConcept(id, name, dto, parseIfMatch(ifMatch), userId);
    res.header('ETag', etag(result.layerVersion));
    return result;
  }

  @Get('concepts/:name')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get a concept',
    description:
      'The Ossie document, attributes, links and flags (kind derived from the roles), rules, supertypes, subtypes, inherited relationships, the concepts that reference it and its version (also the ETag). Also the derived mapping status (none, partial, conflicting, mapped; null for value types and calculated ones) with reason codes, on the concept and on each relationship, and the datasets the mapping reads.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiData(ConceptDetailSchema, { description: 'The concept' })
  @ApiResponse({ status: 404, description: 'Ontology or concept not found' })
  async getConcept(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name') name: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const concept = await this.reader.getConcept(id, name);
    res.header('ETag', etag(concept.version));
    return concept;
  }

  @Put('concepts/:name')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Replace or rename a concept',
    description:
      'Replaces the concept with the Ossie document in the body. If-Match must carry the concept version (428 when absent, 409 when stale). A body name different from the path renames the concept and rewrites every reference (extends, roles, verbalizations, rules, mappings) in the same transaction. 422 with problems on any error in the resulting model. Audited as ontology.concept_updated.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiHeader({ name: 'If-Match', description: 'The concept version, e.g. "3"', required: true })
  @ApiBody(CONCEPT_BODY)
  @ApiData(ConceptReplaceResultSchema, { description: '{ concept, warnings, layerVersion, renamedFrom?, rewritten }' })
  @ApiResponse({ status: 409, description: 'Stale version, or the new name exists' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse(PROBLEMS_422)
  @ApiResponse({ status: 404, description: 'Ontology or concept not found' })
  async replaceConcept(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name') name: string,
    @Body() body: unknown,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
    @Headers('if-match') ifMatch?: string,
  ) {
    const result = await this.service.replaceConcept(id, name, body, parseIfMatch(ifMatch), userId);
    res.header('ETag', etag(result.concept.version));
    return result;
  }

  @Delete('concepts/:name')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a concept',
    description:
      'Deletes the concept, its relationships and its mapping. 409 with details.references while another concept, its mapping or an ontology rule names it. If-Match (the concept version) is optional. Audited as ontology.concept_deleted.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiHeader({ name: 'If-Match', description: 'The concept version', required: false })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({ status: 409, description: 'Referenced, or stale version' })
  @ApiResponse({ status: 404, description: 'Ontology or concept not found' })
  async deleteConcept(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name') name: string,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    await this.service.deleteConcept(id, name, parseIfMatch(ifMatch), userId);
  }

  @Get('concepts/:name/mapping')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get the mapping of a concept', description: 'In the Ossie shape.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiData(ConceptMappingDetailSchema, { description: '{ concept, version, mapping } (mapping null when none)' })
  @ApiResponse({ status: 404, description: 'Ontology or concept not found' })
  async getConceptMapping(@Param('id', ParseUUIDPipe) id: string, @Param('name') name: string) {
    return this.reader.getConceptMapping(id, name);
  }

  @Put('concepts/:name/mapping')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Replace or remove the mapping of a concept',
    description:
      'An Ossie ConceptMapping: { concept?, object_mappings?, link_mappings? } with expressions over dataset.field of the semantic model. Neither list removes the mapping. Unknown datasets or fields are warnings. If-Match (the concept version) is optional; the concept version is incremented. Audited as ontology.mapping_updated (counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiHeader({ name: 'If-Match', description: 'The concept version', required: false })
  @ApiBody({ schema: { type: 'object', additionalProperties: true } })
  @ApiData(ConceptMappingWriteResultSchema, { description: '{ concept, version, mapping, warnings, layerVersion }' })
  @ApiResponse({ status: 409, description: 'Stale version. ONTOLOGY_NO_SEMANTIC_MODEL: a mapping, but the ontology has business concepts only' })
  @ApiResponse(PROBLEMS_422)
  @ApiResponse({ status: 404, description: 'Ontology or concept not found' })
  async putConceptMapping(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name') name: string,
    @Body() body: unknown,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.putConceptMapping(id, name, body, parseIfMatch(ifMatch), userId);
  }

  @Post('validate')
  @ApiTag('BUSINESS_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Validate a concept, mapping or document without saving it',
    description:
      'With ontology (and mapping), validates those documents alone; the ontology document needs version 0.3.0.dev0. Otherwise validates the stored model with a concept (replacing originalName or the same name, else added), a conceptMapping or a whole mapping document applied. Always 200 with { valid, problems }.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(BusinessValidationSchema, { description: '{ valid, problems }' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async validate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ValidateBusinessDto) {
    return this.service.validate(id, dto);
  }

  @Get('export')
  @ApiTag('BUSINESS_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Export the ontology or mapping document',
    description:
      'part=ontology (default) or mapping; format=yaml (default) or json. Ossie draft 0.3.0.dev0, sent as an attachment named <ontology>.ontology.yaml or <ontology>.mapping.yaml. The mapping names the two documents it reads, each with a relative iri: the ontology export and the 0.3 export of the semantic model (GET /api/semantic-models/{id}/export with spec=0.3), in the same format. Save the three files in one folder under the names the downloads give. Without access to the semantic model, its reference is the name of the ontology, without an iri.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiDownload({ 'application/yaml': null, 'application/json': openObject('An Ossie 0.3 ontology or mapping document: its schema is that of the Ossie specification.') }, { description: 'The document' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async export(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ExportBusinessQueryDto,
    @CurrentUser() user: RequestUser,
    @Res() res: FastifyReply,
  ) {
    const format = query.format ?? 'yaml';
    const part = query.part ?? 'ontology';
    const doc = part === 'mapping' ? await this.reader.exportMapping(id, format, this.maySeeSemanticModel(user)) : await this.reader.exportOntology(id);
    const name = part === 'mapping' ? (doc as { ontology_ref: { name: string } }).ontology_ref.name : (doc as { name: string }).name;
    const out = serializeDocument(doc, format);
    res
      .header('Content-Type', out.contentType)
      .header('Content-Disposition', `attachment; filename="${businessExportFileName(name, part, format)}"`)
      .send(out.body);
  }

  @Get('concepts/:name/export')
  @ApiTag('BUSINESS_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Export one concept',
    description: 'The Ossie concept as YAML (default) or JSON, sent as an attachment named <concept>.yaml; ETag is the concept version.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiDownload({ 'application/yaml': null, 'application/json': openObject('An Ossie 0.3 document of one concept: its schema is that of the Ossie specification.') }, { description: 'The concept document' })
  @ApiResponse({ status: 404, description: 'Ontology or concept not found' })
  async exportConcept(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name') name: string,
    @Query() query: ExportConceptQueryDto,
    @Res() res: FastifyReply,
  ) {
    const { document, version } = await this.reader.exportConcept(id, name);
    const out = serializeDocument(document, query.format ?? 'yaml');
    res
      .header('Content-Type', out.contentType)
      .header('Content-Disposition', `attachment; filename="${fileStem(document.name)}.${out.extension}"`)
      .header('ETag', etag(version))
      .send(out.body);
  }

  @Post('import')
  @AcceptsLargeBody()
  @RequestBudget()
  @ApiTag('BUSINESS_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Import an Ossie ontology document',
    description:
      'mode=replace makes the document the business layer; mode=merge adds or replaces concepts by name. A concept that has data here keeps it (a warning when the file would change it). Data links of the other concepts are added when they fit the semantic model; the rest is left out and listed in dataLinks. dataLinks=leave_out adds none (the default when the mapping document says it is of another semantic model). outdated says that the file was exported before the last changes: then acceptOutdated is needed. A file that changes nothing writes no version. Documents are JSON objects or YAML/JSON text, and the ontology document needs version 0.3.0.dev0 (a shape problem otherwise). dryRun returns { added, changed, removed, problems } and writes nothing. Otherwise 422 on any error. If-Match (the layer version from GET /business) is optional. Audited as ontology.business_imported (counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', description: 'The layer version', required: false })
  @ApiData(BusinessImportResultSchema, { description: '{ dryRun, diff: { added, changed, removed }, problems, valid, layerVersion }' })
  @ApiResponse({ status: 409, description: 'The layer changed since it was read. FILE_OUTDATED: details { exportedVersion, currentVersion }' })
  @ApiResponse(PROBLEMS_422)
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async import(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ImportBusinessDto,
    @CurrentUser() user: RequestUser,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.importLayer(id, dto, parseIfMatch(ifMatch), user.id, this.maySeeSemanticModel(user));
  }

  /**
   * Not a route: the benchmark suite install puts its pack's curated layer in
   * place of the seed's (`BusinessLayerImporter`). Unlike `import`, the pack's
   * data links replace those stored.
   */
  async importPackLayer(id: string, pack: { ontology: unknown; mapping: unknown }, person: PersonActor) {
    return this.service.importLayer(id, { mode: 'replace', ...pack }, undefined, person.id, this.maySeeSemanticModel(person), { replaceData: true });
  }

  @Post('seed')
  @RequestBudget()
  @ApiTag('BUSINESS_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Seed a draft business model from the semantic model',
    description:
      'Deterministic, no model call: one EntityType per dataset, a ValueType and an attribute per field, a link per relationship, one concept mapping per dataset. The key of a concept (identify_by) is the primary key of the dataset, else one of its unique_keys (one that a relationship points at first), else the to_columns that most relationships into the dataset name; a dataset with none of these is mapped by row identity (every field, no identify_by), and only a dataset without fields is left unmapped. datasets[].keySource says which: primary_key, unique_key, relationship, row or none. Seeded concepts are drafts (origin seeded, review_status draft). mode=initial (default) answers 409 when the ontology already has a business model; mode=add_missing adds concepts only for datasets that no concept maps to and never changes a stored concept; a dataset whose concept (the one a first seed names for it) is stored as an entity concept without a concept mapping gets no second concept: datasets[] reports it as { dataset, concept, mapped: false, skipped: unmapped_concept }, and mode=map_unmapped gives that concept its mapping. datasets[].skipped is already_mapped or unmapped_concept; when nothing is added nothing is written and datasets[] is still returned. A dataset with a domain in the semantic model gives its entity concept knecta:domain. mode=fill_domains seeds nothing: each entity concept without a domain whose mapping reads exactly one dataset takes that dataset\'s domain, and answers { mode, dryRun, filled, alreadyAssigned, noDatasetDomain, layerVersion }; a concept that has a domain is never changed. mode=map_unmapped seeds nothing: each entity concept that has no concept mapping at all takes the mapping the seed gives the concept of the same name, when every relationship that mapping names still exists on it (identify_by is set only when the concept has none), and answers { mode, mapped: [{ concept, dataset, keySource }], skipped: [{ concept, reason }], layerVersion } with reason no_matching_dataset or relationships_changed; a concept that has a mapping is never changed, nothing else of a concept changes, and nothing is written when there is nothing to map. mode=refresh_descriptions seeds nothing: each concept that has the name the seed gives a dataset or field of the current semantic model, is still a seeded draft (origin seeded, review status draft) and has the description the seed wrote takes the current description of that dataset or field, and answers { mode, dryRun, refreshed, skipped: { not_seeded, reviewed, edited, no_seed_record, unchanged }, layerVersion } as counts. The seed records the SHA-256 of the description it writes; edited means the stored description no longer has that hash. A concept seeded before that was recorded is no_seed_record; with includeUnrecorded it is refreshed when its version is 1 (nothing has written it since the seed) and stays no_seed_record otherwise. Only the description changes (never the name, domain, synonyms, relationships, mapping, origin or review status), a concept whose dataset or field is gone is left alone, dryRun writes nothing and answers the same counts, and dryRun and includeUnrecorded are refused (400) with another mode. Audited as ontology.business_seeded or ontology.business_domains_filled (counts only, never a description).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(BusinessSeedResultSchema, { status: 201, description: '{ mode, added, datasets: [{ dataset, concept?, mapped, keySource?, skipped? }], warnings, layerVersion }; mode=fill_domains: { mode, dryRun, filled, alreadyAssigned, noDatasetDomain, layerVersion }; mode=map_unmapped: { mode, mapped: [{ concept, dataset, keySource }], skipped: [{ concept, reason }], layerVersion }; mode=refresh_descriptions: { mode, dryRun, refreshed, skipped: { not_seeded, reviewed, edited, no_seed_record, unchanged }, layerVersion }' })
  @ApiResponse({ status: 400, description: 'The linked semantic model has no data; dryRun or includeUnrecorded with a mode other than refresh_descriptions' })
  @ApiResponse({ status: 409, description: 'A business model exists (mode initial); ONTOLOGY_DELETING; ONTOLOGY_NO_SEMANTIC_MODEL: there is nothing to seed from, in every mode' })
  @ApiResponse(PROBLEMS_422)
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async seedModel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SeedBusinessDto,
    @CurrentUser('id') userId: string,
  ) {
    if (dto.mode === 'fill_domains') return this.seeder.fillDomains(id, userId);
    if (dto.mode === 'map_unmapped') return this.seeder.mapUnmapped(id, userId);
    if (dto.mode === 'refresh_descriptions') {
      return this.seeder.refreshDescriptions(id, userId, { dryRun: dto.dryRun, includeUnrecorded: dto.includeUnrecorded });
    }
    return this.seeder.seedOntology(id, dto.mode ?? 'initial', userId);
  }

  // -------------------------------------------------------------------------
  // Domains (SMQ.20, #483): the knecta:domain annotation of concepts.
  // -------------------------------------------------------------------------

  @Get('domains')
  @ApiTag('BUSINESS_DOMAINS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List the domains of the business layer',
    description:
      '{ layerVersion, domains: [{ name, concepts, description }] (name order; concepts counts entity concepts, 0 for a listed domain without any), unassigned (entity concepts without a domain) }. Read from PostgreSQL, so it never lags a write. Send layerVersion as If-Match on the domain writes.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(BusinessDomainsSchema, { description: 'The domains' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async getDomains(@Param('id', ParseUUIDPipe) id: string) {
    return this.reader.getDomains(id);
  }

  @Post('domains')
  @RequestBudget()
  @ApiTag('BUSINESS_DOMAINS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add a domain',
    description:
      '{ name, description? }. Lists the domain in the ontology, so it exists without any concept. The name rules of assign apply (422 DOMAIN_NAME_INVALID); a description is trimmed and has at most 1,000 characters (422 DOMAIN_DESCRIPTION_TOO_LONG). 409 DOMAIN_EXISTS when a domain has the name, letter case ignored, with the existing spelling in details.domain. If-Match (the layer version, "0" before the first write) is required. Audited as ontology.business_domain_added (ids, the name, whether it has a description and the layer version).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', description: 'The layer version', required: true })
  @ApiData(DomainWriteResultSchema, { status: 201, description: '{ layerVersion, changed, domains: [{ name, concepts, description }] }' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'DOMAIN_EXISTS, or the layer changed since it was read' })
  @ApiResponse({ status: 422, description: 'DOMAIN_NAME_INVALID or DOMAIN_DESCRIPTION_TOO_LONG' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async addDomain(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddDomainDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.addDomain(id, dto, parseIfMatch(ifMatch), userId);
  }

  @Post('domains/describe')
  @RequestBudget()
  @ApiTag('BUSINESS_DOMAINS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Change the description of a domain',
    description:
      '{ domain, description: string | null }. Sets the description of a domain; null or an empty text removes it. The same text writes nothing (changed 0, the layer version stays). changed counts changed concepts, so it is 0. If-Match (the layer version) is required. Audited as ontology.business_domain_described (ids, the name, whether it has a description and the layer version).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', description: 'The layer version', required: true })
  @ApiData(DomainWriteResultSchema, { description: '{ layerVersion, changed, domains: [{ name, concepts, description }] }' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or DOMAIN_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'The layer changed since it was read' })
  @ApiResponse({ status: 422, description: 'DOMAIN_DESCRIPTION_TOO_LONG' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async describeDomain(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DescribeDomainDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.describeDomain(id, dto, parseIfMatch(ifMatch), userId);
  }

  @Post('domains/assign')
  @RequestBudget()
  @ApiTag('BUSINESS_DOMAINS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Set or clear the domain of concepts',
    description:
      '{ concepts: string[] (1 to 500 names), domain: string | null }. Sets knecta:domain on each named concept, or clears it with null. All or nothing: an unknown name answers 422 CONCEPTS_NOT_FOUND with details.unknown. A domain name is trimmed, has 1 to 60 characters and cannot be "Unassigned" (422 DOMAIN_NAME_INVALID); a name that differs from an existing domain only by letter case takes the existing spelling. The whole model is validated once, each changed concept and the layer get a new version. If-Match (the layer version) is required. Audited as ontology.business_domain_assigned (ids, the domain name and counts).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', description: 'The layer version, e.g. "7"', required: true })
  @ApiData(DomainWriteResultSchema, { description: '{ layerVersion, changed, domains: [{ name, concepts, description }] }' })
  @ApiResponse({ status: 409, description: 'The layer changed since it was read' })
  @ApiResponse({ status: 422, description: 'CONCEPTS_NOT_FOUND, DOMAIN_NAME_INVALID, or the model has errors' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async assignDomain(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignDomainDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.assignDomain(id, dto, parseIfMatch(ifMatch), userId);
  }

  @Post('domains/rename')
  @RequestBudget()
  @ApiTag('BUSINESS_DOMAINS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rename a domain, or merge it into another',
    description:
      '{ from, to }. Every concept of from moves to to, and so does its listed entry; when to is already a domain the two are merged, and to keeps its description or takes that of from. from is matched as GET /domains shows it (404 DOMAIN_NOT_FOUND when it is neither listed nor named by a concept); from equal to to is 400 DOMAIN_UNCHANGED; the name rules of assign apply to to (422 DOMAIN_NAME_INVALID). If-Match (the layer version) is required. Audited as ontology.business_domain_renamed.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', description: 'The layer version', required: true })
  @ApiData(DomainWriteResultSchema, { description: '{ layerVersion, changed, domains: [{ name, concepts, description }] }' })
  @ApiResponse({ status: 400, description: 'DOMAIN_UNCHANGED' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or DOMAIN_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'The layer changed since it was read' })
  @ApiResponse({ status: 422, description: 'DOMAIN_NAME_INVALID' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async renameDomain(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RenameDomainDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.renameDomain(id, dto, parseIfMatch(ifMatch), userId);
  }

  @Post('domains/remove')
  @RequestBudget()
  @ApiTag('BUSINESS_DOMAINS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Remove a domain and keep its concepts',
    description:
      '{ domain }. Removes the listed entry and clears knecta:domain on every concept of the domain; no concept is deleted. 404 DOMAIN_NOT_FOUND when it is neither listed nor named by a concept. If-Match (the layer version) is required. Audited as ontology.business_domain_removed.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', description: 'The layer version', required: true })
  @ApiData(DomainWriteResultSchema, { description: '{ layerVersion, changed, domains: [{ name, concepts, description }] }' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or DOMAIN_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'The layer changed since it was read' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async removeDomain(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RemoveDomainDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.removeDomain(id, dto, parseIfMatch(ifMatch), userId);
  }

  // -------------------------------------------------------------------------
  // Slices for scale (BO.7): served from the Neo4j projection, never the whole layer.
  // Static paths (summary, overview, hierarchy, concepts) cannot clash with concepts/:name.
  // -------------------------------------------------------------------------

  @Get('summary')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get domains, counts and status of the business layer',
    description:
      '{ concepts (entity), valueTypes, attributes, links, domains: [{ name, concepts, attention: { none, partial, conflicting } }] (largest first; no domain is "Unassigned"), domainLinks: [{ from, to, count }] (links between two domains), status: { mapped, partial, conflicting, none } (entity concepts), notConnected (entity concepts with no link to another concept), calculated }. Cached per layer version. Above the safety limit (100,000 concepts or 250,000 relationships) also layerTruncated: true and layerTotals: { concepts, entityConcepts, relationships }.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(BusinessSummarySchema, { description: 'The summary' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 503, description: 'The graph could not be read' })
  async getSummary(@Param('id', ParseUUIDPipe) id: string) {
    return this.slices.summary(id);
  }

  @Get('overview')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get every entity concept and link in compact form',
    description:
      'Entity concepts only, in name order, as parallel arrays: { names, domain (index into domains), degree, status (0 none, 1 partial, 2 conflicting, 3 mapped, -1 no status), domains, links (flat pairs of indices into names) }. Cached per layer version. linksTruncated and linkTotal are set when pairs were left out to stay within 300 KB. Above the safety limit (100,000 concepts or 250,000 relationships) also layerTruncated: true and layerTotals: { concepts, entityConcepts, relationships }.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(BusinessOverviewSchema, { description: 'The overview' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 503, description: 'The graph could not be read' })
  async getOverview(@Param('id', ParseUUIDPipe) id: string) {
    return this.slices.overview(id);
  }

  @Get('concepts')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List concepts',
    description:
      'page, pageSize (default 50, at most 100); filters q (prefix or contains on name, display name, synonyms; prefix matches first), domain ("Unassigned" for none), status (comma list), kindOf (transitive), calculated, connected (entity concepts with or without a link), type (entity | value); sort name (ascending) | degree | attributes (descending). { items: [{ name, type, displayName, domain, kindOf, summary (first 160 characters of the description), linkCount, attributeCount, degree, status, statusReason, calculated }], total, page, pageSize, totalPages }. Above the safety limit (100,000 concepts or 250,000 relationships) also layerTruncated: true and layerTotals: { concepts, entityConcepts, relationships }.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ConceptListPageSchema, { description: 'One page of concepts' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 503, description: 'The graph could not be read' })
  async listConcepts(@Param('id', ParseUUIDPipe) id: string, @Query() query: ListConceptsQueryDto) {
    return this.slices.list(id, query);
  }

  @Get('attributes')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List the first attributes of several concepts',
    description:
      'concept repeated 1 to 100 times (duplicates collapse; names are never split on commas). { items: [{ concept, total (attributes the concept owns, the list\'s attributeCount), attributes: [{ name, valueType (value type or built-in, or null), identifier (the concept\'s identify_by names it) }] (at most 8: identifiers first, then the rest, each by name) }], layerVersion }. items follow the order asked; a name that is not a concept of the ontology is left out. Index cached per layer version. Above the safety limit (100,000 concepts or 250,000 relationships) also layerTruncated: true and layerTotals: { concepts, entityConcepts, relationships }.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'concept', type: String, isArray: true, required: true, description: 'A concept name; repeat for several (at most 100)' })
  @ApiData(ConceptAttributesListSchema, { description: 'The attributes per concept' })
  @ApiResponse({ status: 400, description: 'No concept, or more than 100' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 503, description: 'The graph could not be read' })
  async getAttributes(@Param('id', ParseUUIDPipe) id: string, @Query() query: ConceptAttributesQueryDto) {
    return this.slices.attributes(id, query.concept);
  }

  @Get('concepts/:name/neighbourhood')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get the concepts and links around one concept',
    description:
      'depth 1-3 (default 1), limit (default 60, at most 150 concepts, the centre included), expand (group ids, repeated or comma-separated). { center, concepts: [{ ..., summary, status, statusReason, sources, depth, attributes, flags }], relationships (links only: [{ key, owner, name, kind, verbalizes, multiplicity, roles: [{ concept, roleName, position, valueType }], calculated, status, statusReason, inheritedFrom? }]), groups: [{ id, around, relationshipKey, label, count }] (more than 12 concepts behind one relationship name collapse into a group), truncated, total }. Links the centre inherits from a supertype carry inheritedFrom. attributesTruncated is set when attributes were left out to stay within 300 KB (attributeCount is the full count), and relationshipsTruncated with relationshipTotal when links were left out as well. Above the safety limit (100,000 concepts or 250,000 relationships) also layerTruncated: true and layerTotals: { concepts, entityConcepts, relationships }.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiData(BusinessNeighbourhoodSchema, { description: 'The neighbourhood' })
  @ApiResponse({ status: 404, description: 'Ontology or concept not found' })
  @ApiResponse({ status: 503, description: 'The graph could not be read' })
  async getNeighbourhood(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name') name: string,
    @Query() query: NeighbourhoodQueryDto,
  ) {
    return this.slices.neighbourhood(id, name, query);
  }

  @Get('hierarchy')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get one level of the concept hierarchy',
    description:
      'parent omitted: entity concepts without a declared supertype. [{ name, displayName, children, descendants, parents }] in name order; a concept with several parents appears under each. At most limit rows (default 1000); X-Total-Count gives the full count. The answer is a list, so for a layer above the safety limit the notice of the other slices is in headers: X-Layer-Truncated: true and X-Layer-Totals (JSON).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(HierarchyRowSchema.array(), { description: 'The rows' })
  @ApiResponse({ status: 404, description: 'Ontology or parent concept not found' })
  @ApiResponse({ status: 503, description: 'The graph could not be read' })
  async getHierarchy(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: HierarchyQueryDto,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const { rows, total, layerTruncated, layerTotals } = await this.slices.hierarchy(id, query.parent, query.limit);
    res.header('X-Total-Count', String(total));
    if (layerTruncated) {
      res.header('X-Layer-Truncated', 'true');
      res.header('X-Layer-Totals', JSON.stringify(layerTotals));
    }
    return rows;
  }

  @Inject(DomainSuggestionService) private readonly domainSuggestions!: DomainSuggestionService;

  @Post('domains/suggest')
  @RequestBudget()
  @ApiTag('BUSINESS_DOMAINS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Suggest domains for concepts without saving them',
    description:
      'Body { scope?: "unassigned" (default) | "all", llmProvider? }. First, with no model: an entity concept whose mapping reads exactly one dataset takes that dataset\'s domain from the semantic model (source semantic_model). Then one model call (phase domains) for the entity concepts left, at most 400 by name (report.truncated and report.remaining beyond that); the model sees names, display names, the first sentence of each description, parents and link pairs, never a dataset or a value. The answer is sanitised in code: unknown names and repeats are dropped and counted, at most semanticModel.domains.max domains overall. Nothing is saved and no concept changes: apply what you keep with POST domains/assign. Returns { layerVersion, suggestions: [{ concept, displayName, currentDomain, domain, reason, source, newDomain }], unassigned, domains: [{ name, existing, concepts }], report: { fromModel, fromAi, dropped, fallback?, skippedAi?, truncated?, remaining? }, usage: { promptTokens, completionTokens } }. report.fallback (llm_error | invalid_response) when the call failed twice; report.skippedAi "disabled" while semanticModel.domains.enabled is off. Spends tokens: 10 per user per minute. Audited as ontology.business_domains_suggested (counts and token numbers only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody({ type: SuggestBusinessDomainsDto, required: false })
  @ApiData(DomainSuggestionResultSchema, { description: 'The suggestion' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'LLM_NOT_CONFIGURED: a model call is needed and no provider is configured' })
  @ApiResponse({ status: 429, description: `Too many suggestions (details.retryAfterSeconds). ${TOKEN_BUDGET_429}` })
  async suggestDomains(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
    // The body is optional (no body suggests for the unassigned concepts), so it is parsed here
    @Body() body?: unknown,
  ) {
    const input = validate(body ?? {}, suggestBusinessDomainsSchema);
    await this.domainSuggestions.checkRateLimit(userId);
    return this.domainSuggestions.suggest(id, input, userId);
  }

  @Inject(MappingSuggestionService) private readonly mappingSuggestions!: MappingSuggestionService;

  @Post('mapping-suggestions')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Suggest tables and fields for concepts without data, without saving them',
    description:
      'For each concept without a mapping: the dataset of the semantic model that fits best, a field for each attribute, the declared relationship for each relationship, and up to 3 other datasets, each with a strength (strong, check, none) and reason codes. Built in code from names, other names, descriptions, value kinds, keys and declared relationships, and from embeddings a build stored: no model call, no statement on a data source, no data value; the same layer gives the same answer. Two concepts never have the same dataset as strong, and a tie is check. choices names the dataset a person picked for a concept, to get the fields of that one. Nothing is saved: send what is confirmed to POST business/mappings/apply. Every concept with data, every value type and every calculated concept is left out. 30 requests per user per minute. Audited as ontology.business_mappings_suggested (counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(MappingSuggestionPageSchema, { description: 'One page of concepts, in the order of the layer' })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'ONTOLOGY_NO_SEMANTIC_MODEL: connect one first' })
  @ApiResponse({ status: 422, description: 'CONCEPTS_NOT_FOUND (details.unknown); CHOICES_NOT_FOUND (details.concepts, details.datasets)' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds)' })
  async suggestMappings(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SuggestMappingsDto,
    @CurrentUser('id') userId: string,
  ) {
    await this.mappingSuggestions.checkRateLimit(userId);
    return this.mappingSuggestions.suggest(id, dto, userId);
  }

  @Post('mappings/apply')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Apply the tables and fields a person confirmed for concepts',
    description:
      'Writes the mapping of up to 500 concepts, all or nothing, as one version of the change history (mappings_connected). The server checks every dataset, field and declared relationship again and builds the mapping itself. An attribute or relationship that is not named stays without data. A relationship is connected only through a declared relationship of the semantic model between the two datasets, whose other concept has data or is in the same request; it never becomes a join. A concept that has a mapping is never overwritten: the whole request is refused. A concept without identify_by takes the attributes on the key of its dataset. If-Match (the layer version) is required. Audited as ontology.business_mappings_connected (counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', description: 'The layer version, e.g. "7"', required: true })
  @ApiData(ApplyMappingsResultSchema, { description: 'The layer version after the write and the new status of each concept' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({
    status: 409,
    description:
      'ONTOLOGY_NO_SEMANTIC_MODEL; CONCEPT_ALREADY_CONNECTED: some concepts have a mapping, which is not replaced (details.concepts); the layer changed since it was read; ONTOLOGY_DELETING',
  })
  @ApiResponse({ status: 422, description: 'MAPPINGS_INVALID (details.problems: [{ code, concept, dataset?, attribute?, field?, relationship?, semanticRelationship?, message }]), or the model has errors' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async applyMappings(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApplyMappingsDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.applyMappings(id, dto.items, parseIfMatch(ifMatch), userId);
  }

  // BO.8: injected as a property so the constructor stays as BO.4 left it.
  @Inject(BusinessSearchService) private readonly searchService!: BusinessSearchService;

  @Get('search')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Search the business layer by meaning',
    description:
      'Hybrid search over concepts, relationship sentences, KPIs (metrics) and rules: one embedding call for q, cosine similarity against the ontology\'s concept, relationship and metric embeddings, and lexical matching on names, display names, synonyms, verbalizations and rule text, fused by reciprocal rank fusion. No chat-model call. Without an embedding provider, when the embedding or graph read fails, or when your daily AI budget is used up, mode is lexical. q is 2-200 characters, limit 1-50 (default 20), types a comma-separated subset of concept,relationship,kpi,rule (default all). conceptKind (entity or value) limits the concept results to entity concepts or value types; other types are not affected. 60 searches per user per minute. The query text is never logged or audited.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(BusinessSearchPageSchema, {
    description:
      "{ results: [{ type, key, title, subtitle, snippet, score, matchedBy: 'meaning' | 'name' | 'synonym' | 'sentence', concept, conceptKind?, ownerConcept? }], tookMs, mode: 'hybrid' | 'lexical' }; concept is the concept to centre the graph on; conceptKind ('entity' | 'value') is set on concept results, ownerConcept (the entity concept whose attribute it is, or null) on value types",
  })
  @ApiResponse({ status: 400, description: 'q, types or limit invalid' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 429, description: 'Too many searches (details.retryAfterSeconds)' })
  async search(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: BusinessSearchQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    await this.searchService.checkRateLimit(userId);
    return this.searchService.searchFor(userId, id, query);
  }

  // CH.8 (#1169). The reads are in history/business-history.controller.ts; these write, so they are here.

  @Post('history/:version/elements/:lineageId/restore')
  @RequestBudget()
  @ApiTag('BUSINESS_HISTORY')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restore one element of the business layer',
    description:
      'Brings one concept (with its mapping and relationships), one relationship, one mapping or the root record back to how it was after the version, as a new version. A concept that was renamed gets its old name back, and the references to it are rewritten. A deleted concept is added again under its old lineage, with the relationships of other concepts that its deletion cost (includeReferences, default true): those that named it and were removed in the version that deleted it, or by an edit or a deletion of a person within the 10 versions before. Each comes back with its link in the mapping of its concept. What cannot come back is a warning. A mapping over a dataset or field that the semantic model does not have is a warning too. dryRun answers what would change and writes nothing; there a refusal is part of the answer. The reason is kept with the version. 30 per user per minute, dry runs included. Audited as ontology.business_restored (names and counts).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader(RESTORE_HEADER)
  @ApiData(ElementRestoreSchema, { description: 'Dry run: { canRestore, refusals, fromVersion, nextVersion, changes, changesTotal, impact }. Restored: { version, element, impact }' })
  @ApiResponse({ status: 404, description: `${RESTORE_404}. HISTORY_ELEMENT_NOT_FOUND: no version has the element` })
  @ApiResponse({
    status: 409,
    description: `RESTORE_ELEMENT_ABSENT: it did not exist at that version; RESTORE_NOTHING_TO_CHANGE; RESTORE_REFERENCE_MISSING: it names concepts that do not exist now (details.missing), or its own concept does not; RESTORE_NAME_TAKEN: another concept has its name; ${RESTORE_409}`,
  })
  @ApiResponse({ status: 422, description: RESTORE_422 })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 429, description: 'Too many restores (details.retryAfterSeconds)' })
  async restoreElement(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseVersionPipe) version: number,
    @Param('lineageId', ParseUUIDPipe) lineageId: string,
    @Body() dto: RestoreBusinessElementDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.restoreElement(id, version, lineageId, dto, parseIfMatch(ifMatch), userId);
  }

  @Post('history/:version/restore')
  @RequestBudget()
  @ApiTag('BUSINESS_HISTORY')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restore the whole business layer',
    description:
      'Brings every concept, relationship and mapping and the root record back to how they were after the version, as a new version. The ontology itself, its name and its data graph stay. dryRun lists the versions that would be undone and the counts, and writes nothing; there a refusal is part of the answer. The reason is kept with the version. 10 per user per minute, dry runs included. Audited as ontology.business_restored (names and counts).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader(RESTORE_HEADER)
  @ApiData(WholeRestoreSchema, { description: 'Dry run: { canRestore, refusals, fromVersion, nextVersion, undone, undoneTotal, counts, impact }. Restored: { version, counts, impact }' })
  @ApiResponse({ status: 404, description: RESTORE_404 })
  @ApiResponse({ status: 409, description: `RESTORE_NOTHING_TO_CHANGE: it is already as at that version; ${RESTORE_409}` })
  @ApiResponse({ status: 422, description: RESTORE_422 })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 429, description: 'Too many restores (details.retryAfterSeconds)' })
  async restoreLayer(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseVersionPipe) version: number,
    @Body() dto: RestoreBusinessLayerDto,
    @CurrentUser() user: RequestUser,
    @Headers('if-match') ifMatch?: string,
  ) {
    const restored = await this.service.restoreLayer(id, version, dto, parseIfMatch(ifMatch), user.id);
    return 'undone' in restored ? { ...restored, undone: await withVisibleModels(this.access, user, restored.undone) } : restored;
  }

  // XL.7 (#1264): the Excel workbook of the concepts (docs/specs/EXCEL-WORKBOOKS.md).

  // Injected as a property, as the search is
  @Inject(OntologyExcelService) private readonly excel!: OntologyExcelService;

  @Post('excel/export')
  @ApiTag('BUSINESS_DOCUMENTS')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Export the business concepts as an Excel workbook',
    description:
      'Runs in the background: answers at once with the job; poll GET excel/jobs/{jobId}, then download its file, kept for 24 hours. ' +
      'Sheets Domains, Concepts, Attributes and Relationships, in the words of the concept form. Changes nothing on the ontology. ' +
      'One running Excel job per person and ontology. At most 10 per user per minute. ' +
      'Audited as ontology.business_exported (format xlsx and counts; never content) when the job completes.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'BUSINESS_MODEL_EMPTY: no concepts; ONTOLOGY_DELETING, or EXCEL_JOB_RUNNING: a job of yours on this ontology runs (details.jobId), or 2 Excel jobs of yours run (details.jobId null)' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 exports per minute (details.retryAfterSeconds)' })
  async exportExcel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.excel.export(id, user.id, this.maySeeSemanticModel(user));
  }

  // XL.8 (#1265): the check and the import of an edited workbook.

  @Inject(OntologyExcelImportService) private readonly excelImporter!: OntologyExcelImportService;

  /** The write is this controller's to give: the jobs never reach the write service themselves. */
  private workbookWrite(ontologyId: string, user: RequestUser): ImportOntologyWorkbook {
    return (request, version) => this.service.importWorkbook(ontologyId, request, version, user.id, this.maySeeSemanticModel(user));
  }

  @Post('excel/check')
  @ApiTag('BUSINESS_DOCUMENTS')
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: WORKBOOK_UPLOAD_SCHEMA })
  @ApiOperation({
    summary: 'Check an edited Excel workbook of the business concepts',
    description:
      'Runs in the background: answers at once with the job; poll GET excel/jobs/{jobId} for its report: what the file would change, ' +
      'the rows that need fixing and, for a file of an older version, who changed the ontology since. Changes nothing. A check that ' +
      'finds problems completes, with report.valid false. At most 10 per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 400, description: 'No file, not an .xlsx file, or a mode that is neither merge nor replace' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'ONTOLOGY_BUILDING, ONTOLOGY_DELETING, or EXCEL_JOB_RUNNING: a job of yours on this ontology runs (details.jobId), or 2 Excel jobs of yours run (details.jobId null)' })
  @ApiResponse({ status: 413, description: 'The file is larger than 10 MB' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 checks per minute (details.retryAfterSeconds)' })
  async checkExcel(@Param('id', ParseUUIDPipe) id: string, @Req() req: FastifyRequest, @CurrentUser() user: RequestUser) {
    await this.excelImporter.assertMayCheck(user.id);
    const { file, mode } = await readWorkbookUpload(req);
    return this.excelImporter.check(id, file, mode, user.id, this.workbookWrite(id, user));
  }

  @Post('excel/import')
  @ApiTag('BUSINESS_DOCUMENTS')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Import a checked Excel workbook of the business concepts',
    description:
      'Applies the file of one completed check, in the background, on the layer version that check read; the file is read and checked ' +
      'again. One version of change history. Rules, calculated concepts and existing data connections stay. A file of an older version ' +
      'needs acceptOutdated. dataLinks=use_fitting or leave_out chooses whether the data links of the file that fit are added (the report of ' +
      'the check counts them; default leave_out for a file of another semantic model). Audited as ontology.business_imported (format xlsx ' +
      'and counts; never content). At most 10 per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or EXCEL_JOB_NOT_FOUND: no such check of yours on this ontology' })
  @ApiResponse({
    status: 409,
    description:
      'CHECK_NOT_COMPLETED, CHECK_HAS_PROBLEMS, WORKBOOK_OUTDATED (details.fileVersion, currentVersion), LAYER_VERSION_STALE, ' +
      'ONTOLOGY_BUILDING, ONTOLOGY_DELETING or EXCEL_JOB_RUNNING (also when 2 Excel jobs of yours run)',
  })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 imports per minute (details.retryAfterSeconds)' })
  async importExcel(@Param('id', ParseUUIDPipe) id: string, @Body() body: OntologyFileImportDto, @CurrentUser() user: RequestUser) {
    return this.excelImporter.import(id, body, user.id, this.workbookWrite(id, user));
  }

  // Before `:jobId`, which would take it
  @Get('excel/jobs/latest')
  @ApiTag('BUSINESS_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get your latest Excel job',
    description: 'Your own latest job on the ontology, of one kind if `kind` is given. A job is deleted 24 hours after it ended.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'kind', required: false, enum: ['export', 'check', 'import'] })
  @ApiData(ExcelJobSchema, { description: EXCEL_JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_EXCEL_JOB })
  async latestExcelJob(@Param('id', ParseUUIDPipe) id: string, @Query() query: ExcelJobKindQueryDto, @CurrentUser('id') userId: string) {
    return this.excel.latest(id, query.kind, userId);
  }

  @Get('excel/jobs/:jobId')
  @ApiTag('BUSINESS_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get an Excel job', description: 'Only whoever started the job sees it. A job is deleted 24 hours after it ended.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobSchema, { description: EXCEL_JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_EXCEL_JOB })
  async excelJob(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.excel.job(id, jobId, userId);
  }

  @Post('excel/jobs/:jobId/cancel')
  @ApiTag('BUSINESS_DOCUMENTS')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Stop an Excel job', description: 'The job ends as cancelled shortly after. Not possible once it saves.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which is stopping (`canCancel` is false)' })
  @ApiResponse({ status: 404, description: NO_EXCEL_JOB })
  @ApiResponse({ status: 409, description: 'EXCEL_JOB_NOT_RUNNING: the job has ended, or is saving' })
  async cancelExcelJob(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.excel.cancel(id, jobId, userId);
  }

  @Get('excel/jobs/:jobId/file')
  @ApiTag('BUSINESS_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Download the workbook of an export',
    description: 'The file of a completed export, sent as an attachment named after the ontology. Kept for 24 hours.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiDownload({ [XLSX_CONTENT_TYPE]: 'binary' }, { description: 'The workbook' })
  @ApiResponse({ status: 404, description: NO_EXCEL_JOB })
  @ApiResponse({ status: 409, description: 'EXCEL_FILE_NOT_READY: the job is no completed export' })
  async excelFile(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @CurrentUser('id') userId: string,
    @Res() res: FastifyReply,
  ) {
    sendWorkbook(res, await this.excel.file(id, jobId, userId));
  }

  // OSL.8 (#1511): YAML and JSON documents in the background, as jobs of format `document`.

  @Inject(OntologyDocumentImportService) private readonly documents!: OntologyDocumentImportService;

  /** The write of a document job, as `workbookWrite`. */
  private documentWrite(ontologyId: string, user: RequestUser): ImportOntologyDocument {
    return ({ onStep, dryRun, mode, ontology, mapping, fileName, dataLinks }, version) =>
      this.service.importDocuments(
        ontologyId,
        // What the person had to accept was judged from the check's report
        { mode, dryRun, ontology, mapping, dataLinks, fileName: [...fileName].slice(0, 200).join(''), acceptOutdated: true },
        version,
        user.id,
        this.maySeeSemanticModel(user),
        onStep,
      );
  }

  @Post('document/check')
  @ApiTag('BUSINESS_DOCUMENTS')
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: DOCUMENT_UPLOAD_SCHEMA })
  @ApiOperation({
    summary: 'Check a YAML or JSON ontology file',
    description:
      'Runs in the background: answers at once with the job; poll GET document/jobs/{jobId} for its report, which has the shape of a ' +
      'workbook report: what the files would change, the problems, the data links that fit and, for a file of an older version, who ' +
      'changed the ontology since. Changes nothing. A check that finds problems completes, with report.valid false. At most 10 per ' +
      'user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 400, description: 'No file, not a .yaml, .yml or .json file, more than two files, or a mode that is neither merge nor replace' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'ONTOLOGY_BUILDING, ONTOLOGY_DELETING, or EXCEL_JOB_RUNNING: a job of yours on this ontology runs (details.jobId), or 2 file jobs of yours run (details.jobId null)' })
  @ApiResponse({ status: 413, description: 'The files are larger than 10 MB' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 checks per minute (details.retryAfterSeconds)' })
  async checkDocument(@Param('id', ParseUUIDPipe) id: string, @Req() req: FastifyRequest, @CurrentUser() user: RequestUser) {
    await this.documents.assertMayCheck(user.id);
    const { files, mode } = await readDocumentUpload(req);
    return this.documents.check(id, files, mode, user.id, this.documentWrite(id, user));
  }

  @Post('document/import')
  @ApiTag('BUSINESS_DOCUMENTS')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Import a checked YAML or JSON ontology file',
    description:
      'Applies the files of one completed check, in the background, on the layer version that check read; they are read and checked ' +
      'again. One version of change history, none when nothing differs. A file of an older version needs acceptOutdated. ' +
      'Audited as ontology.business_imported (counts only). At most 10 per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or EXCEL_JOB_NOT_FOUND: no such check of yours on this ontology' })
  @ApiResponse({
    status: 409,
    description:
      'CHECK_NOT_COMPLETED, CHECK_HAS_PROBLEMS, WORKBOOK_OUTDATED (details.fileVersion, currentVersion), LAYER_VERSION_STALE, ' +
      'ONTOLOGY_BUILDING, ONTOLOGY_DELETING or EXCEL_JOB_RUNNING (also when 2 file jobs of yours run)',
  })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 imports per minute (details.retryAfterSeconds)' })
  async importDocument(@Param('id', ParseUUIDPipe) id: string, @Body() body: OntologyFileImportDto, @CurrentUser() user: RequestUser) {
    return this.documents.import(id, body, user.id, this.documentWrite(id, user));
  }

  // Before `:jobId`, which would take it
  @Get('document/jobs/latest')
  @ApiTag('BUSINESS_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get your latest document job',
    description: 'Your own latest YAML or JSON check or import on the ontology. A job is deleted 24 hours after it ended.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'kind', required: false, enum: ['check', 'import'] })
  @ApiData(ExcelJobSchema, { description: EXCEL_JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_EXCEL_JOB })
  async latestDocumentJob(@Param('id', ParseUUIDPipe) id: string, @Query() query: ExcelJobKindQueryDto, @CurrentUser('id') userId: string) {
    return this.documents.latest(id, query.kind, userId);
  }

  @Get('document/jobs/:jobId')
  @ApiTag('BUSINESS_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get a document job', description: 'Only whoever started the job sees it. A job is deleted 24 hours after it ended.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobSchema, { description: EXCEL_JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_EXCEL_JOB })
  async documentJob(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.documents.job(id, jobId, userId);
  }

  @Post('document/jobs/:jobId/cancel')
  @ApiTag('BUSINESS_DOCUMENTS')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Stop a document job', description: 'The job ends as cancelled shortly after. Not possible once it saves.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which is stopping (`canCancel` is false)' })
  @ApiResponse({ status: 404, description: NO_EXCEL_JOB })
  @ApiResponse({ status: 409, description: 'EXCEL_JOB_NOT_RUNNING: the job has ended, or is saving' })
  async cancelDocumentJob(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.documents.cancel(id, jobId, userId);
  }
}

/** The blank workbook belongs to no ontology, so it is outside the `:id` routes. */
@ApiTag('BUSINESS_DOCUMENTS')
@Controller('ontologies')
export class OntologyExcelTemplateController {
  constructor(private readonly excel: OntologyExcelService) {}

  @Get('excel/template')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'Download a blank ontology workbook',
    description: 'The sheets of an export with a small example, without ids or a version. Sent as an attachment; no job.',
  })
  @ApiDownload({ [XLSX_CONTENT_TYPE]: 'binary' }, { description: 'knecta-ontology-template.xlsx' })
  async template(@Res() res: FastifyReply) {
    sendWorkbook(res, await this.excel.template());
  }

  @Get('business/template')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'Download a starter ontology file',
    description:
      'An Ossie 0.3 ontology with the examples of the Excel template, to edit and import. format=yaml (default, with a comment that explains the words) or json (the same text as the description). Sent as an attachment; no job.',
  })
  @ApiDownload(
    { 'application/yaml': null, 'application/json': openObject('An Ossie 0.3 ontology document: its schema is that of the Ossie specification.') },
    { description: 'knecta-ontology-starter.yaml or knecta-ontology-starter.json' },
  )
  async starter(@Query() query: StarterOntologyQueryDto, @Res() res: FastifyReply) {
    const file = ontologyStarter(query.format ?? 'yaml');
    res
      .header('Content-Type', file.contentType)
      .header('Content-Disposition', `attachment; filename="${file.fileName}"`)
      .send(file.body);
  }
}
