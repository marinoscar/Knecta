import { Controller, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { parseModelVersion } from './semantic-model-elements.service';
import { RelationshipRecheckService } from './relationship-recheck.service';

/** SMQ.13 (#321): run the proof of one relationship again. */
@ApiTags('Semantic Models')
@Controller('semantic-models/:id/elements')
export class RelationshipRecheckController {
  constructor(private readonly service: RelationshipRecheckService) {}

  @Post(':elementId/recheck')
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Run the proof of one relationship again',
    description:
      'Runs the relationship proof (target unique, join probe, containment and orphans, better than a decoy column, dense integer guard) on the relationship as it is stored now, read-only against the warehouse. Updates the check status, reason code and evidence (counts and ratios only) and the cardinality in the Knecta extension; never moves the relationship in or out of the model and never changes a review decision. A statement that cannot run gives `inconclusive`. Requires `semantic_models:write`; audited `semantic_model.relationship_rechecked`.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid' })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The model version (`modelVersion`) the request is based on. 409 MODEL_VERSION_STALE when it is no longer current, 428 when absent.',
  })
  @ApiResponse({ status: 200, description: 'The element with its new evidence, and the new model version' })
  @ApiResponse({ status: 400, description: 'NOT_A_RELATIONSHIP' })
  @ApiResponse({ status: 404, description: 'Model or element not found' })
  @ApiResponse({ status: 409, description: 'Stale model version, or the relationship is not in the document' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async recheck(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('elementId', ParseUUIDPipe) elementId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.recheck(id, elementId, parseModelVersion(ifMatch), userId);
  }
}
