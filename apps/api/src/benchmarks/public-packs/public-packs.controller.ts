import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { z } from 'zod';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { SuiteKeyParamDto } from '../suites/dto/suite-key.dto';
import { PublicPackService } from './public-pack.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { PublicPackInstallStartedSchema, PublicPackSchema, PublicPackUninstalledSchema } from './public-packs.responses';

/** Body of `POST /api/benchmarks/public-packs/:key/install`. */
export const installPublicPackSchema = z
  .object({
    /** The administrator has seen the source, the licence and the size: required, must be true. */
    acknowledgeSourceAndLicence: z.literal(true),
    /** Stratified sample size; null installs every question. Default: the pack's default sample. */
    sampleSize: z.number().int().min(10).max(5000).nullable().optional(),
  })
  .strict();

/**
 * Optional public packs (BM.21, #258; docs/specs/BENCHMARKS.md §4.6): list
 * them with source, licence and size; download and install one on an
 * administrator's explicit request; uninstall. Reads need `benchmarks:read`,
 * install and uninstall `benchmarks:run`. An installed pack is then a suite
 * like any other (`/api/benchmarks/suites/:key`), with generated semantics.
 */
@ApiTag('BENCHMARK_PACKS')
@ApiResponse({ status: 400, description: 'The key, the query or the body is not valid' })
@Controller('benchmarks/public-packs')
export class PublicPacksController {
  constructor(private readonly service: PublicPackService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({
    summary: 'List public packs',
    description:
      'Nothing is downloaded. Each pack lists its files (official address, host, size, whether the SHA-256 is pinned or overridden), files the administrator must supply, the grading rule, hints, sample option, and blockers that stop an install.',
  })
  @ApiData(PublicPackSchema.array(), { description: 'Public packs' })
  async list() {
    return this.service.list();
  }

  @Get(':key')
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_READ] })
  @ApiOperation({ summary: 'Get a public pack', description: 'Its source, licence, files, install state (state not_installed, installing, uninstalling, ready or failed), the steps of its latest operation (progress) and exclusions.' })
  @ApiParam({ name: 'key', type: String, example: 'bird-minidev' })
  @ApiResponse({ status: 404, description: 'Unknown public pack' })
  @ApiData(PublicPackSchema, { description: 'The pack' })
  async get(@Param() params: SuiteKeyParamDto) {
    return this.service.get(params.key);
  }

  @Post(':key/install')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_RUN] })
  @ApiOperation({
    summary: 'Install a public pack in the background',
    description:
      'Requires acknowledgeSourceAndLicence: true. Downloads each file from the publisher, verifies its SHA-256 (a mismatch deletes the file and fails the install), loads the pack into its own PostgreSQL database with a read-only login, runs each gold SQL once and excludes those that fail. ' +
      '409 CHECKSUM_UNKNOWN (names the override variable) or SUPPLIED_FILE_MISSING before anything is downloaded; a blocked download fails the install naming the host. Semantics are generated afterwards (POST /api/benchmarks/suites/:key/generated).',
  })
  @ApiParam({ name: 'key', type: String, example: 'bird-minidev' })
  @ApiBody({ schema: { type: 'object', required: ['acknowledgeSourceAndLicence'], properties: { acknowledgeSourceAndLicence: { type: 'boolean', enum: [true] }, sampleSize: { type: 'integer', nullable: true, example: 150 } } } })
  @ApiData(PublicPackInstallStartedSchema, { status: 202, description: '{ key, status, started, sampleSize }' })
  @ApiResponse({ status: 409, description: 'CHECKSUM_UNKNOWN, SUPPLIED_FILE_MISSING or SUITE_BUSY' })
  async install(@Param() params: SuiteKeyParamDto, @Body() body: unknown, @CurrentUser() user: RequestUser) {
    const parsed = installPublicPackSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Confirm the source and licence (acknowledgeSourceAndLicence: true) before downloading',
        details: parsed.error.flatten(),
      });
    }
    return this.service.install(params.key, user, { sampleSize: parsed.data.sampleSize });
  }

  @Delete(':key')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.BENCHMARKS_RUN] })
  @ApiOperation({
    summary: 'Uninstall a public pack in the background',
    description:
      'Poll GET /api/benchmarks/public-packs/:key: state uninstalling, then not_installed, or failed; the same request goes on with what is left. Drops its database and login, deletes its connection and generated variant; benchmark rows are kept. Downloads stay unless deleteFiles=true.',
  })
  @ApiParam({ name: 'key', type: String, example: 'bird-minidev' })
  @ApiQuery({ name: 'deleteFiles', required: false, type: Boolean })
  @ApiResponse({ status: 202, description: '{ key, status: uninstalling, started, deleteFiles, progress }' })
  @ApiResponse({ status: 409, description: 'SUITE_BUSY, BENCHMARK_RUNNING, CONNECTION_IN_USE (another semantic model uses its connection) or SEMANTIC_MODEL_IN_USE (someone built another ontology on the generated model); nothing is removed' })
  @ApiData(PublicPackUninstalledSchema, { description: 'Whether the pack was uninstalled and its files deleted' })
  async uninstall(@Param() params: SuiteKeyParamDto, @Query('deleteFiles') deleteFiles: string | undefined, @CurrentUser() user: RequestUser) {
    return this.service.uninstall(params.key, user, { deleteFiles: deleteFiles === 'true' });
  }
}
