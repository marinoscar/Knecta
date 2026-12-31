import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** Column of the chosen names (`ontology_package_imports`). */
const name = z.string().trim().min(1).max(200);

export const packageCheckSchema = z.object({
  ontologyName: name,
  /** Required for a package with a semantic model. */
  modelName: name.optional(),
  /** As for a new model from a file: a name of `sourceNames` to a connection and database. */
  sourceMap: z
    .record(z.string().min(1).max(255), z.object({ connectionId: z.string().uuid(), database: z.string().min(1).max(255).nullable() }))
    .refine((map) => Object.keys(map).length <= 20, 'At most 20 sources')
    .optional(),
});
export class PackageCheckBodyDto extends createZodDto(packageCheckSchema) {}
