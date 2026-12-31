import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  PayloadTooLargeException,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { AccessService } from '../../access/access.service';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { AcceptsLargeBody } from '../../common/body-limit/large-body';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { RateLimiter } from '../../oauth/rate-limiter';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { BusinessOntologyService } from '../business/business-ontology.service';
import { OntologiesService } from '../ontologies.service';
import { PackageCheckBodyDto } from './ontology-package-import.dto';
import { PackageImportSchema } from './ontology-package-import.responses';
import { OntologyPackageImportService, type PackageWrites } from './ontology-package-import.service';
import { PACKAGE_MAX_BYTES } from './package-format';

export const PACKAGE_UPLOADS_PER_MINUTE = 10;

const AUTH: Parameters<typeof Auth>[0] = {
  permissions: [PERMISSIONS.ONTOLOGIES_WRITE, PERMISSIONS.SEMANTIC_MODELS_WRITE, PERMISSIONS.CONNECTIONS_READ],
};
const VIEW = 'The package as it is now; poll GET while status is running';
const NOT_FOUND = 'PACKAGE_NOT_FOUND: no such package of yours';

/** The one file of the multipart body, in the field `file`. */
async function readUpload(req: FastifyRequest): Promise<{ bytes: Buffer; name: string }> {
  if (!req.isMultipart?.()) throw new BadRequestException('Send the package as multipart/form-data, in the field file');
  let file: { bytes: Buffer; name: string } | undefined;
  try {
    for await (const part of req.parts({ limits: { fileSize: PACKAGE_MAX_BYTES, files: 1 } })) {
      if (part.type === 'file') file = { bytes: await part.toBuffer(), name: part.filename };
    }
  } catch (error) {
    if ((error as { code?: string }).code !== 'FST_REQ_FILE_TOO_LARGE') throw error;
    throw new PayloadTooLargeException('The package is larger than 20 MB');
  }
  if (!file) throw new BadRequestException('No file provided in the request');
  if (!file.name.toLowerCase().endsWith('.zip')) {
    throw new BadRequestException({ code: 'PACKAGE_UNREADABLE', message: 'Only a package (.knecta.zip) can be imported' });
  }
  return file;
}

/** A package becomes a new semantic model and ontology (OSL.11, #1514). */
@ApiTag('ONTOLOGY_PACKAGE')
@Controller('ontologies/packages')
export class OntologyPackageImportController {
  private readonly uploadLimiter = new RateLimiter('ontology.package.upload', PACKAGE_UPLOADS_PER_MINUTE, 60_000);

  constructor(
    private readonly imports: OntologyPackageImportService,
    private readonly business: BusinessOntologyService,
    private readonly ontologies: OntologiesService,
    private readonly access: AccessService,
  ) {}

  /** The writes are this controller's to give: the job never reaches the write service itself. */
  private writes(): PackageWrites {
    return {
      importConcepts: async (ontologyId, request, person) => {
        const result = await this.business.importLayer(
          ontologyId,
          request,
          undefined,
          person.id,
          async (modelId) => (await this.access.levelOf(person, 'semantic_model', modelId)) !== null,
        );
        return { notFitting: result.dataLinks.notFitting };
      },
      connectSemanticModel: (ontologyId, semanticModelId, person) => this.ontologies.connectSemanticModel(ontologyId, semanticModelId, person),
    };
  }

  @Post()
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth(AUTH)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary', description: 'The package (.knecta.zip, at most 20 MB)' } },
    },
  })
  @ApiOperation({
    summary: 'Upload a package to import',
    description:
      'Stores the file and reads it in the background: answers at once; poll GET packages/{packageId}. Nothing is created. The file is ' +
      'forgotten after the import, or a day without use. At most 5 stored per user and 10 uploads per minute.',
  })
  @ApiData(PackageImportSchema, { status: 202, description: VIEW })
  @ApiResponse({ status: 400, description: 'No file, or PACKAGE_UNREADABLE: not a .zip package' })
  @ApiResponse({ status: 409, description: 'PACKAGE_LIMIT: 5 packages are stored (details.max)' })
  @ApiResponse({ status: 413, description: 'The file is larger than 20 MB' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 uploads per minute (details.retryAfterSeconds)' })
  async upload(@Req() req: FastifyRequest, @CurrentUser() user: RequestUser) {
    const hit = await this.uploadLimiter.hit(user.id);
    if (!hit.allowed) {
      throw new HttpException(
        { code: 'RATE_LIMITED', message: 'Too many requests; try again later', details: { retryAfterSeconds: hit.retryAfterSeconds } },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return this.imports.upload(await readUpload(req), user);
  }

  @Get(':packageId')
  @Auth(AUTH)
  @ApiOperation({ summary: 'Get a package', description: 'What the file holds, the choices, the check, the progress and what was made. Only whoever uploaded it sees it.' })
  @ApiParam({ name: 'packageId', type: String, format: 'uuid' })
  @ApiData(PackageImportSchema, { description: VIEW })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  async get(@Param('packageId', ParseUUIDPipe) packageId: string, @CurrentUser('id') userId: string) {
    return this.imports.view(packageId, userId);
  }

  @Post(':packageId/check')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth(AUTH)
  @ApiOperation({
    summary: 'Check a package on chosen connections',
    description:
      'Stores the choices and checks them in the background, writing nothing else: the tables are looked up on each connection. Voids the earlier check.',
  })
  @ApiParam({ name: 'packageId', type: String, format: 'uuid' })
  @ApiData(PackageImportSchema, { status: 202, description: VIEW })
  @ApiResponse({ status: 400, description: 'modelName is missing for a package with a semantic model' })
  @ApiResponse({ status: 404, description: `${NOT_FOUND}, or a connection that is unknown or not shared with you` })
  @ApiResponse({
    status: 409,
    description:
      'PACKAGE_JOB_RUNNING, PACKAGE_NOT_READ, PACKAGE_FILE_GONE, PACKAGE_IMPORT_STARTED, SEMANTIC_MODEL_NAME_TAKEN or ONTOLOGY_NAME_TAKEN',
  })
  async check(@Param('packageId', ParseUUIDPipe) packageId: string, @Body() body: PackageCheckBodyDto, @CurrentUser() user: RequestUser) {
    return this.imports.check(packageId, body, user);
  }

  @Post(':packageId/import')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth(AUTH)
  @ApiOperation({
    summary: 'Import a checked package',
    description:
      'Makes a new semantic model and a new ontology in the background, with the choices of the passed check. Nothing that exists is ' +
      'changed. Audited as ontology.package_imported (ids and counts).',
  })
  @ApiParam({ name: 'packageId', type: String, format: 'uuid' })
  @ApiData(PackageImportSchema, { status: 202, description: VIEW })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  @ApiResponse({ status: 409, description: 'PACKAGE_NOT_CHECKED, PACKAGE_JOB_RUNNING or PACKAGE_FILE_GONE' })
  @ApiResponse({ status: 429, description: 'TOKEN_BUDGET_EXCEEDED: a package with a semantic model builds a graph, which calls a model' })
  async startImport(@Param('packageId', ParseUUIDPipe) packageId: string, @CurrentUser() user: RequestUser) {
    return this.imports.startImport(packageId, user, this.writes());
  }

  @Post(':packageId/continue')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth(AUTH)
  @ApiOperation({ summary: 'Continue a stopped import', description: 'Goes on from the first step that is not done. What was made is not made again.' })
  @ApiParam({ name: 'packageId', type: String, format: 'uuid' })
  @ApiData(PackageImportSchema, { status: 202, description: VIEW })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  @ApiResponse({ status: 409, description: 'PACKAGE_NOT_STOPPED, PACKAGE_JOB_RUNNING or PACKAGE_FILE_GONE' })
  @ApiResponse({ status: 429, description: 'TOKEN_BUDGET_EXCEEDED' })
  async resume(@Param('packageId', ParseUUIDPipe) packageId: string, @CurrentUser() user: RequestUser) {
    return this.imports.resume(packageId, user, this.writes());
  }

  @Post(':packageId/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth(AUTH)
  @ApiOperation({
    summary: 'Stop the job of a package',
    description: 'Reading and checking stop at once. An import stops after the step that runs, and can be continued.',
  })
  @ApiParam({ name: 'packageId', type: String, format: 'uuid' })
  @ApiData(PackageImportSchema, { status: 202, description: VIEW })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  @ApiResponse({ status: 409, description: 'PACKAGE_NOT_RUNNING' })
  async cancel(@Param('packageId', ParseUUIDPipe) packageId: string, @CurrentUser('id') userId: string) {
    return this.imports.cancel(packageId, userId);
  }

  @Delete(':packageId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auth(AUTH)
  @ApiOperation({ summary: 'Delete a package', description: 'Forgets the file and what was said about it. What the import made stays.' })
  @ApiParam({ name: 'packageId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  @ApiResponse({ status: 409, description: 'PACKAGE_JOB_RUNNING' })
  async remove(@Param('packageId', ParseUUIDPipe) packageId: string, @CurrentUser('id') userId: string) {
    await this.imports.remove(packageId, userId);
  }
}
