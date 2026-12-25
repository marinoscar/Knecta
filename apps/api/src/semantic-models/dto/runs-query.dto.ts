import { RunStatus } from '@prisma/client';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** An empty parameter (`?status=`) counts as absent. */
const blankIsAbsent = <S extends z.ZodTypeAny>(schema: S) => z.preprocess((v) => (v === '' ? undefined : v), schema);

/** `GET /api/semantic-models/runs`. `pageSize` has no maximum: this route never had one, and scripts may rely on it. */
export const semanticModelRunsQuerySchema = z.object({
  page: blankIsAbsent(z.coerce.number().int().min(1).default(1)),
  pageSize: blankIsAbsent(z.coerce.number().int().min(1).default(20)),
  status: blankIsAbsent(z.nativeEnum(RunStatus).optional()),
});

export class SemanticModelRunsQueryDto extends createZodDto(semanticModelRunsQuerySchema) {}
