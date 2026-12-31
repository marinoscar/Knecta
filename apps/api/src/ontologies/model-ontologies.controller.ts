import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { DataLinkService } from './data-link.service';
import { SemanticModelOntologiesSchema } from './ontologies.responses';

/** Under the semantic model, answered by the ontologies, which the semantic models do not import. */
@ApiTag('SEMANTIC_MODELS')
@Controller('semantic-models')
export class ModelOntologiesController {
  constructor(private readonly service: DataLinkService) {}

  @Get(':id/ontologies')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List the ontologies that use a semantic model',
    description:
      'The ontologies on the model that you can reach, with whether each graph is the one of the stored model and how many concepts have data, the number of the others, and per table the concepts that read it. Without `ontologies:read`, `items` and `tables` are empty and every ontology is counted in `hidden`. Never a description, expression or query text.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(SemanticModelOntologiesSchema, { description: 'Ontologies on the model' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async ontologies(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.service.ontologiesOf(id, user);
  }
}
