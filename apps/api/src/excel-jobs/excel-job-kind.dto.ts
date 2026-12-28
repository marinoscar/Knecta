import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export class ExcelJobKindQueryDto extends createZodDto(z.object({ kind: z.enum(['export', 'check', 'import']).optional() })) {}
