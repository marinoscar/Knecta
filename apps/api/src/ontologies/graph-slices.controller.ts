import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';

import { Auth } from '../auth/decorators/auth.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import {
  GRAPH_SEARCH_DEFAULT_LIMIT,
  GRAPH_SEARCH_MAX_LIMIT,
  GRAPH_SEARCH_MAX_QUERY,
  GraphSearchQueryDto,
} from './dto/graph-search.dto';
import { GraphSlicesService } from './graph-slices.service';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { GraphDatasetDetailSchema, GraphOverviewSchema, GraphSearchPageSchema } from './ontologies.responses';

/** Small reads of the physical graph (OB.8, #698). */
@ApiTag('ONTOLOGY_GRAPH')
@Controller('ontologies/:id/graph')
export class GraphSlicesController {
  constructor(private readonly service: GraphSlicesService) {}

  @Get('overview')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get an overview of the data graph',
    description:
      'Datasets with their field counts, relationships and metrics, ordered by name, without fields, YAML or descriptions. from, to and a metric\'s datasets are indices into datasets; a metric\'s datasets are in the order of the semantic model. At most 5,000 datasets, 20,000 relationships and 5,000 metrics: truncated says that something is left out, and totals always hold the real counts.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(GraphOverviewSchema, { description: '{ ontologyId, datasets: [{ name, label, fieldCount }], relationships: [{ name, from, to }], metrics: [{ name, label, datasets }], totals: { datasets, fields, relationships, metrics }, truncated }' })
  @ApiResponse({ status: 400, description: 'Ontology graph is not ready' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async overview(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.overview(id);
  }

  @Get('datasets/:name')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get one dataset of the data graph with its neighbours',
    description:
      'The dataset, its fields, its relationships in both directions with the datasets at the other end, and the metrics that use it. Nodes and edges have the shape, ids and properties of GET /api/ontologies/{id}/graph, without embeddings; the datasets in related also come without yaml. At most 2,000 fields, 500 relationships and 500 metrics: truncated says that something is left out.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'name', type: String, description: 'Dataset name, URL-encoded' })
  @ApiData(GraphDatasetDetailSchema, { description: '{ dataset, fields, relationships, related, metrics, metricEdges, truncated }' })
  @ApiResponse({ status: 400, description: 'Ontology graph is not ready' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or DATASET_NOT_FOUND' })
  async dataset(@Param('id', ParseUUIDPipe) id: string, @Param('name') name: string) {
    return this.service.dataset(id, name);
  }

  @Get('search')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Search datasets, metrics and fields by name',
    description:
      'Names and labels that contain q, ignoring case: datasets first, then metrics, then fields; within each, exact matches, then prefixes. The query text is never logged or audited.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'q', type: String, description: `1 to ${GRAPH_SEARCH_MAX_QUERY} characters, trimmed` })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: `1 to ${GRAPH_SEARCH_MAX_LIMIT}, default ${GRAPH_SEARCH_DEFAULT_LIMIT}`,
  })
  @ApiData(GraphSearchPageSchema, { description: "{ items: [{ type: 'dataset' | 'metric' | 'field', name, label, dataset, datasets? }], truncated }; dataset is the dataset itself or the dataset of the field, null for a metric, which has datasets" })
  @ApiResponse({ status: 400, description: 'q or limit invalid, or ontology graph is not ready' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async search(@Param('id', ParseUUIDPipe) id: string, @Query() query: GraphSearchQueryDto) {
    return this.service.search(id, query.q, query.limit);
  }
}
