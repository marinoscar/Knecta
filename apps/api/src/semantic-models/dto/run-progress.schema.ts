import { getSchemaPath } from '@nestjs/swagger';
import { JobProgressDto } from '../../common/jobs/job-progress.dto';

const names = { type: 'array', items: { type: 'string' } };
const old = (type: string) => ({ type, nullable: true, deprecated: true, description: 'Deprecated: read `steps`, `stepIndex` and `percent`' });

/** The `progress` of a run in the answers that have one (#821). */
export const RUN_PROGRESS_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    status: { type: 'string', enum: ['pending', 'planning', 'executing', 'completed', 'failed', 'cancelled'] },
    progress: {
      allOf: [
        { $ref: getSchemaPath(JobProgressDto) },
        {
          type: 'object',
          properties: {
            errorDetails: { type: 'object', nullable: true, description: 'The numbers behind `context_exceeds_model_window`' },
            failedTables: { ...names, description: 'Tables that could not be profiled or described' },
            tokensUsed: {
              type: 'object',
              properties: { prompt: { type: 'integer' }, completion: { type: 'integer' }, total: { type: 'integer' } },
            },
            relationships: { type: 'array', items: { type: 'object' }, description: 'Relationships checked so far; only of a run over several connections' },
            currentStep: old('string'),
            currentStepLabel: old('string'),
            profiledTables: old('integer'),
            completedTables: old('integer'),
            totalTables: old('integer'),
            percentComplete: old('integer'),
          },
        },
      ],
    },
  },
};
