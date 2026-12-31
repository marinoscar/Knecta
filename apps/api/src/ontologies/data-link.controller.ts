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
import { OntologyDataLinkSchema } from './ontologies.responses';

@ApiTag('ONTOLOGIES')
@Controller('ontologies')
export class OntologyDataLinkController {
  constructor(private readonly service: DataLinkService) {}

  @Get(':id/data-link')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get where the data of an ontology lives',
    description:
      'The semantic model of the ontology, its connections and tables, which tables the graph has and whether the graph is the one of the stored model. A model you may not use is `{ hidden: true }`: then `sources` is empty and `tables` holds those of the graph only. Never a description, expression or query text.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(OntologyDataLinkSchema, { description: 'Where the data lives' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async dataLink(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.service.ofOntology(id, user);
  }
}
