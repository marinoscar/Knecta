import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const connectSemanticModelSchema = z.object({ semanticModelId: z.string().uuid() }).strict();

export class ConnectSemanticModelDto extends createZodDto(connectSemanticModelSchema) {}
