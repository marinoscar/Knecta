import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { DeletionPreviewService } from './deletion-preview.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { DeletionPreviewSchema } from './deletion.responses';

/** What deleting an ontology would remove (#749). */
@ApiTag('ONTOLOGIES')
@Controller('ontologies/:id/deletion')
export class DeletionPreviewController {
  constructor(private readonly service: DeletionPreviewService) {}

  @Get('preview')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_DELETE] })
  @ApiOperation({
    summary: 'Preview what deleting an ontology would remove',
    description:
      'Counts only: never a chat title, a question or the name of a person. Changes nothing and is not audited. chats leaves benchmark chats out: people counts their owners, yours is the caller\'s own, activeShares counts links that are neither revoked nor expired. concepts.byPeople counts concepts that a person added or reviewed; an edit of a seeded draft does not count. graph is null when Neo4j does not answer within 3 seconds or the ontology has no graph. blockedBy says why a deletion would be refused now. The semantic model is not deleted.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DeletionPreviewSchema, { description: '{ chats: { count, people, yours, activeShares }, concepts: { count, byPeople }, verifiedQueries, graph: { datasets, fields, metrics, relationships } | null, checkups, semanticModel: { id, name }, blockedBy: ONTOLOGY_BUILDING | ONTOLOGY_DELETING | null }' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:delete' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async preview(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') userId: string) {
    return this.service.preview(id, userId);
  }
}
