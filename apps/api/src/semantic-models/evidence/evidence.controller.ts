import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { EvidenceSummarySchema } from '../semantic-models.responses';
import { EvidenceSummaryService } from './evidence-summary.service';

/** SCE.13 (#1347): what a model learned from the SQL people wrote. */
@ApiTag('SEMANTIC_MODELS')
@Controller('semantic-models/:id/evidence')
export class EvidenceController {
  constructor(private readonly service: EvidenceSummaryService) {}

  @Get('summary')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get what a semantic model learned from views, SQL files and query history',
    description:
      'The last read of each source, with its outcome, and how many claims about the tables of the model are stored from it. ' +
      'Counts and codes only: never a statement, an expression or the name of a view. ' +
      'Empty for a model that no run has read SQL for.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(EvidenceSummarySchema, { description: 'The claims by kind and the last read of each source' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async summary(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.summary(id);
  }
}
