import { ApiProperty } from '@nestjs/swagger';
import { BUILD_ERROR_CODES, BUILD_SKIP_CODES, type BuildStepCode } from '../build/build-error-code';
import {
  BUILD_KINDS,
  BUILD_STATUSES,
  BUILD_STEP_KEYS,
  BUILD_STEP_STATES,
  type BuildKind,
  type BuildReport,
  type BuildStatus,
  type BuildStepKey,
  type BuildStepState,
} from '../build/build-steps';

/** One step of a build: keys, codes and counts only. */
export class OntologyBuildStepDto {
  @ApiProperty({ enum: BUILD_STEP_KEYS, example: 'embed_graph' })
  key!: BuildStepKey;

  @ApiProperty({ enum: BUILD_STEP_STATES, example: 'running' })
  state!: BuildStepState;

  @ApiProperty({ example: 6400 })
  done!: number;

  @ApiProperty({
    example: 10500,
    description: 'Nodes for load_graph, texts for embed_graph and embed_concepts, concepts for the other two',
  })
  total!: number;

  @ApiProperty({
    enum: [...BUILD_ERROR_CODES, ...BUILD_SKIP_CODES],
    nullable: true,
    example: null,
    description: 'Why the step failed or was skipped',
  })
  errorCode!: BuildStepCode | null;
}

class OntologyBuildVerifiedQueriesDto {
  @ApiProperty({ example: 8 })
  checked!: number;

  @ApiProperty({ type: [String], format: 'uuid', description: 'Ids of the verified queries that no longer ran and were disabled' })
  disabled!: string[];

  @ApiProperty({
    type: [String],
    format: 'uuid',
    required: false,
    description: 'Ids of the active verified queries not checked, because their SQL does not tell which connection they use; absent when none',
  })
  notChecked?: string[];
}

class OntologyBuildConceptsDto {
  @ApiProperty({ example: 120 })
  checked!: number;

  @ApiProperty({ type: [String], description: 'Names of the concepts mapped to a table or field the semantic model no longer has' })
  gaps!: string[];
}

/** Result of a rebuild (#696): counts, ids and concept names only. */
export class OntologyBuildReportDto implements BuildReport {
  @ApiProperty({ type: OntologyBuildVerifiedQueriesDto, required: false })
  verifiedQueries?: OntologyBuildVerifiedQueriesDto;

  @ApiProperty({ type: OntologyBuildConceptsDto, required: false })
  concepts?: OntologyBuildConceptsDto;
}

/** The latest build of an ontology (OB.4, #694). */
export class OntologyBuildDto {
  @ApiProperty({ enum: BUILD_KINDS })
  kind!: BuildKind;

  @ApiProperty({
    enum: BUILD_STATUSES,
    description: 'partial: the ontology is ready and usable, but a step after load_graph failed',
  })
  status!: BuildStatus;

  @ApiProperty({ example: 27, description: 'Whole number that never goes down within a build; 100 only when completed' })
  percent!: number;

  @ApiProperty({ example: 2, description: '1-based: the running step, or the first failed one, or the last' })
  stepIndex!: number;

  @ApiProperty({ example: 5 })
  stepCount!: number;

  @ApiProperty({ format: 'date-time' })
  startedAt!: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  finishedAt!: Date | null;

  @ApiProperty({ type: [OntologyBuildStepDto] })
  steps!: OntologyBuildStepDto[];

  @ApiProperty({
    type: OntologyBuildReportDto,
    nullable: true,
    description: 'Result of a rebuild, written when it ends; a retry keeps it. Null for a creation and while a rebuild runs',
  })
  report!: OntologyBuildReportDto | null;
}

class OntologySemanticModelDto {
  @ApiProperty()
  name!: string;

  @ApiProperty({ example: 'ready' })
  status!: string;
}

/** An ontology as the list and get routes return it. */
export class OntologyResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ format: 'uuid' })
  semanticModelId!: string;

  @ApiProperty({ type: OntologySemanticModelDto, nullable: true })
  semanticModel!: OntologySemanticModelDto | null;

  @ApiProperty({ enum: ['creating', 'ready', 'failed'] })
  status!: string;

  @ApiProperty()
  dataAgentEnabled!: boolean;

  @ApiProperty({ type: String, nullable: true, description: 'Benchmark suite that owns the ontology' })
  benchmarkSuiteKey!: string | null;

  @ApiProperty()
  nodeCount!: number;

  @ApiProperty()
  relationshipCount!: number;

  @ApiProperty({ type: String, nullable: true })
  errorMessage!: string | null;

  @ApiProperty({
    type: OntologyBuildDto,
    nullable: true,
    description: 'Progress and outcome of the latest build; null for an ontology built before builds were recorded',
  })
  build!: OntologyBuildDto | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  createdByUserId!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: Date;
}

export class OntologyListResponseDto {
  @ApiProperty({ type: [OntologyResponseDto] })
  items!: OntologyResponseDto[];

  @ApiProperty()
  total!: number;

  @ApiProperty()
  page!: number;

  @ApiProperty()
  pageSize!: number;

  @ApiProperty()
  totalPages!: number;
}
