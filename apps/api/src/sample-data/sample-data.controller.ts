import { Controller, Delete, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';
import { TOKEN_BUDGET_429 } from '../ai-usage/token-budget.exception';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { SampleDataSchema, type SampleDataView } from './sample-data.responses';
import { SampleDataService } from './sample-data.service';

/** The sample data an administrator installs to try Knecta (#1007). */
@ApiTag('SAMPLE_DATA')
@Controller('sample-data')
export class SampleDataController {
  constructor(private readonly service: SampleDataService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_READ] })
  @ApiOperation({
    summary: 'Get the sample data',
    description: 'What the sample is, whether it is installed, what would stop an install, and the steps of the latest operation.',
  })
  @ApiData(SampleDataSchema, { description: 'The sample data' })
  async get(): Promise<SampleDataView> {
    return this.service.getView();
  }

  @Post('install')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({
    permissions: [PERMISSIONS.SYSTEM_SETTINGS_WRITE, PERMISSIONS.CONNECTIONS_WRITE, PERMISSIONS.SEMANTIC_MODELS_WRITE, PERMISSIONS.ONTOLOGIES_WRITE],
  })
  @ApiOperation({
    summary: 'Install the sample data',
    description:
      "In the background: downloads the files from GitHub and checks them, loads them into a new database on Knecta's own PostgreSQL server, " +
      'and makes the connection with a read-only login, the semantic model, the ontology and its verified questions. Poll the sample data for the steps. ' +
      'After a failure, or when something is missing, it goes on with the rest; a complete install is returned unchanged. ' +
      'Audited as sample_data.installed or sample_data.install_failed (ids, codes and counts only).',
  })
  @ApiData(SampleDataSchema, { status: 202, description: 'The install has started, or was complete already' })
  @ApiResponse({
    status: 409,
    description:
      'SAMPLE_DATA_BUSY (an install or a removal runs, or its ontology is being built), DATABASE_EXISTS (the database or its login exists and the sample did not create it), ' +
      'INSUFFICIENT_PRIVILEGE (details.missing, and details.adminSql for a PostgreSQL administrator) or SEMANTIC_MODEL_NAME_TAKEN; nothing is created',
  })
  @ApiResponse({ status: 429, description: `${TOKEN_BUDGET_429}. Not when nothing is left to embed, or without an embeddings key` })
  async install(@CurrentUser() user: RequestUser): Promise<SampleDataView> {
    return this.service.install(user);
  }

  @Delete()
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({
    permissions: [PERMISSIONS.SYSTEM_SETTINGS_WRITE, PERMISSIONS.CONNECTIONS_DELETE, PERMISSIONS.SEMANTIC_MODELS_DELETE, PERMISSIONS.ONTOLOGIES_DELETE],
  })
  @ApiOperation({
    summary: 'Remove the sample data',
    description:
      "In the background: deletes the ontology with every person's chats on it and its verified questions, the semantic model with its edits, the connection, " +
      'and the database with its login. It cannot be undone. A removal that failed goes on when it is asked for again. Audited as sample_data.removed (ids and counts only).',
  })
  @ApiData(SampleDataSchema, { status: 202, description: 'The removal has started' })
  @ApiResponse({ status: 404, description: 'SAMPLE_DATA_NOT_INSTALLED' })
  @ApiResponse({
    status: 409,
    description:
      'SAMPLE_DATA_BUSY (an install or a removal runs, or its ontology is being built), SAMPLE_DATA_IN_USE (details.semanticModels: others on its connection; ' +
      'details.ontologies: others on its semantic model), RUN_IN_PROGRESS (a generation run on it is live) or BENCHMARK_RUNNING (a benchmark on its ontology is queued or running); nothing is removed',
  })
  async remove(@CurrentUser('id') userId: string): Promise<SampleDataView> {
    return this.service.remove(userId);
  }
}
