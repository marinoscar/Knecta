import { Prisma } from '@prisma/client';

const VALUES: Record<string, () => unknown> = {
  String: () => 'text',
  Int: () => 1,
  BigInt: () => 1n,
  Float: () => 0.5,
  Decimal: () => new Prisma.Decimal('0.5'),
  Boolean: () => true,
  DateTime: () => new Date('2026-01-02T03:04:05.000Z'),
  Json: () => ({}),
};

/**
 * A row with every column of a Prisma model, as an unselected read returns it:
 * null for an optional column, a plain value for the others. A column added to
 * the model is in the row at once, so a test that compares a response with
 * its schema sees whether the API lets it out.
 */
export function prismaRow(model: Prisma.ModelName, values: Record<string, unknown> = {}): Record<string, any> {
  const { fields } = Prisma.dmmf.datamodel.models.find((m) => m.name === model)!;
  const row: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.kind === 'object') continue;
    if (field.isList) row[field.name] = [];
    else if (!field.isRequired) row[field.name] = null;
    else if (field.kind === 'enum') row[field.name] = Prisma.dmmf.datamodel.enums.find((e) => e.name === field.type)!.values[0].name;
    else if (field.isId || /Id$/.test(field.name)) row[field.name] = '123e4567-e89b-42d3-a456-426614174000';
    else row[field.name] = VALUES[field.type]();
  }
  return { ...row, ...values };
}
