import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { suiteKeyParamSchema } from '../../suites/dto/suite-key.dto';

/** `POST /api/benchmarks/checks` body: the suite to check. */
export const startChecksSchema = z.object({ suite: suiteKeyParamSchema.shape.key }).strict();
export class StartChecksDto extends createZodDto(startChecksSchema) {}

/** `GET /api/benchmarks/checks/latest?suite=`. */
export const latestChecksQuerySchema = z.object({ suite: suiteKeyParamSchema.shape.key });
export class LatestChecksQueryDto extends createZodDto(latestChecksQuerySchema) {}

/** `:id` of a check run. */
export const checkRunIdParamSchema = z.object({ id: z.string().uuid() });
export class CheckRunIdParamDto extends createZodDto(checkRunIdParamSchema) {}
