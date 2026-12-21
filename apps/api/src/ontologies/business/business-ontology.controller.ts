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
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiParam, ApiProduces, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { BusinessOntologyService, parseIfMatch } from './business-ontology.service';
import { BusinessOntologyReadService, fileStem, serializeDocument } from './business-ontology-read.service';
import { BusinessSeedService } from './business-seed.service';
import { BusinessSearchService } from './business-search.service';
import { BusinessSearchQueryDto } from './dto/business-search.dto';
import {
  ExportBusinessQueryDto,
  ExportConceptQueryDto,
  ImportBusinessDto,
  SeedBusinessDto,
  ValidateBusinessDto,
} from './dto/business.dto';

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
@ApiTags('Ontologies')
@Controller('ontologies/:id/business')
export class BusinessOntologyController {
  constructor(
    private readonly service: BusinessOntologyService,
    private readonly reader: BusinessOntologyReadService,
    private readonly seeder: BusinessSeedService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'The business model record (ontologies:read)',
    description:
      'Name, description, ai_context, prefixes, rules, annotations, the layer version, counts (concepts, entity and value types, relationships, mappings) and projectionStale (a failed Neo4j projection refresh, retried by this read). Before the first write, exists is false, version 0 and every count 0.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'The business model record' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async getModel(@Param('id', ParseUUIDPipe) id: string) {
    return this.reader.getModel(id);
  }

  @Post('concepts')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @ApiOperation({
    summary: 'Create a concept (ontologies:write)',
    description:
      'Adds an Ossie concept. The whole resulting model is validated: 422 with problems on any error; warnings come back with the 201. Audited as ontology.concept_created (ids, name and counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody(CONCEPT_BODY)
  @ApiResponse({ status: 201, description: '{ concept, warnings, layerVersion }; ETag is the concept version' })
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

  @Get('concepts/:name')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'One concept (ontologies:read)',
    description:
      'The Ossie document, attributes, links and flags (kind derived from the roles), rules, supertypes, subtypes, inherited relationships, the concepts that reference it and its version (also the ETag). Also the derived mapping status (none, partial, conflicting, mapped; null for value types and calculated ones) with reason codes, on the concept and on each relationship, and the datasets the mapping reads.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiResponse({ status: 200, description: 'The concept' })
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
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @ApiOperation({
    summary: 'Replace or rename a concept (ontologies:write)',
    description:
      'Replaces the concept with the Ossie document in the body. If-Match must carry the concept version (428 when absent, 409 when stale). A body name different from the path renames the concept and rewrites every reference (extends, roles, verbalizations, rules, mappings) in the same transaction. 422 with problems on any error in the resulting model. Audited as ontology.concept_updated.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiHeader({ name: 'If-Match', description: 'The concept version, e.g. "3"', required: true })
  @ApiBody(CONCEPT_BODY)
  @ApiResponse({ status: 200, description: '{ concept, warnings, layerVersion, renamedFrom?, rewritten }' })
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
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a concept (ontologies:write)',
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
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({ summary: 'The concept mapping in the Ossie shape (ontologies:read)' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiResponse({ status: 200, description: '{ concept, version, mapping } (mapping null when none)' })
  @ApiResponse({ status: 404, description: 'Ontology or concept not found' })
  async getConceptMapping(@Param('id', ParseUUIDPipe) id: string, @Param('name') name: string) {
    return this.reader.getConceptMapping(id, name);
  }

  @Put('concepts/:name/mapping')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @ApiOperation({
    summary: 'Replace the concept mapping (ontologies:write)',
    description:
      'An Ossie ConceptMapping: { concept?, object_mappings?, link_mappings? } with expressions over dataset.field of the semantic model. Neither list removes the mapping. Unknown datasets or fields are warnings. If-Match (the concept version) is optional; the concept version is incremented. Audited as ontology.mapping_updated (counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiHeader({ name: 'If-Match', description: 'The concept version', required: false })
  @ApiBody({ schema: { type: 'object', additionalProperties: true } })
  @ApiResponse({ status: 200, description: '{ concept, version, mapping, warnings, layerVersion }' })
  @ApiResponse({ status: 409, description: 'Stale version' })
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
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Validate without saving (ontologies:write)',
    description:
      'With ontology (and mapping), validates those documents alone. Otherwise validates the stored model with a concept (replacing originalName or the same name, else added), a conceptMapping or a whole mapping document applied. Always 200 with { valid, problems }.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: '{ valid, problems }' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async validate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ValidateBusinessDto) {
    return this.service.validate(id, dto);
  }

  @Get('export')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'Export the ontology or mapping document (ontologies:read)',
    description:
      'part=ontology (default) or mapping; format=yaml (default) or json. Ossie draft 0.3.0.dev0, sent as an attachment named <ontology>.ontology.yaml or <ontology>.mapping.yaml.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiProduces('application/yaml', 'application/json')
  @ApiResponse({ status: 200, description: 'The document' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async export(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ExportBusinessQueryDto,
    @Res() res: FastifyReply,
  ) {
    const format = query.format ?? 'yaml';
    const part = query.part ?? 'ontology';
    const doc = part === 'mapping' ? await this.reader.exportMapping(id) : await this.reader.exportOntology(id);
    const name = part === 'mapping' ? (doc as { ontology_ref: { name: string } }).ontology_ref.name : (doc as { name: string }).name;
    const out = serializeDocument(doc, format);
    res
      .header('Content-Type', out.contentType)
      .header('Content-Disposition', `attachment; filename="${fileStem(name)}.${part}.${out.extension}"`)
      .send(out.body);
  }

  @Get('concepts/:name/export')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'Export one concept (ontologies:read)',
    description: 'The Ossie concept as YAML (default) or JSON, sent as an attachment named <concept>.yaml; ETag is the concept version.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String })
  @ApiProduces('application/yaml', 'application/json')
  @ApiResponse({ status: 200, description: 'The concept document' })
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
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Import an Ossie ontology (and mapping) document (ontologies:write)',
    description:
      'mode=replace makes the document the business layer (without a mapping document, mappings of concepts that remain are kept); mode=merge adds or replaces concepts and mappings by name. Documents are JSON objects or YAML/JSON text. dryRun returns { added, changed, removed, problems } and writes nothing. Otherwise 422 on any error. If-Match (the layer version from GET /business) is optional. Audited as ontology.business_imported (counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', description: 'The layer version', required: false })
  @ApiResponse({ status: 200, description: '{ dryRun, diff: { added, changed, removed }, problems, valid, layerVersion }' })
  @ApiResponse({ status: 409, description: 'The layer changed since it was read' })
  @ApiResponse(PROBLEMS_422)
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async import(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ImportBusinessDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.importLayer(id, dto, parseIfMatch(ifMatch), userId);
  }

  @Post('seed')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @ApiOperation({
    summary: 'Seed a draft business model from the semantic model (ontologies:write)',
    description:
      'Deterministic, no model call: one EntityType per dataset, a ValueType and an attribute per field, identify_by from the primary key, a link per relationship, one concept mapping per keyed dataset. Seeded concepts are drafts (origin seeded, review_status draft). mode=initial (default) answers 409 when the ontology already has a business model; mode=add_missing adds concepts only for datasets that no concept maps to and never changes a stored concept. Audited as ontology.business_seeded (counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 201, description: '{ mode, added, datasets: [{ dataset, concept?, mapped, skipped? }], warnings, layerVersion }' })
  @ApiResponse({ status: 400, description: 'The linked semantic model has no data' })
  @ApiResponse({ status: 409, description: 'A business model exists (mode initial)' })
  @ApiResponse(PROBLEMS_422)
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async seedModel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SeedBusinessDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.seeder.seedOntology(id, dto.mode ?? 'initial', userId);
  }

  // BO.8: injected as a property so the constructor stays as BO.4 left it.
  @Inject(BusinessSearchService) private readonly searchService!: BusinessSearchService;

  @Get('search')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'Search the business layer by meaning (ontologies:read)',
    description:
      'Hybrid search over concepts, relationship sentences, KPIs (metrics) and rules: one embedding call for q, cosine similarity against the ontology\'s concept, relationship and metric embeddings, and lexical matching on names, display names, synonyms, verbalizations and rule text, fused by reciprocal rank fusion. No chat-model call. Without an embedding provider, or when the embedding or graph read fails, mode is lexical. q is 2-200 characters, limit 1-50 (default 20), types a comma-separated subset of concept,relationship,kpi,rule (default all). 60 searches per user per minute. The query text is never logged or audited.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({
    status: 200,
    description:
      "{ results: [{ type, key, title, subtitle, snippet, score, matchedBy: 'meaning' | 'name' | 'synonym' | 'sentence', concept }], tookMs, mode: 'hybrid' | 'lexical' }; concept is the concept to centre the graph on",
  })
  @ApiResponse({ status: 400, description: 'q, types or limit invalid' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 429, description: 'Too many searches (details.retryAfterSeconds)' })
  async search(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: BusinessSearchQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    this.searchService.checkRateLimit(userId);
    return this.searchService.search(id, query);
  }
}
