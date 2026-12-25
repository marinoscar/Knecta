import type { ArgumentMetadata } from '@nestjs/common';
import { ZodValidationException } from 'nestjs-zod';
import { describeValidationError } from '../validation/validation-problems';
import { ParseUUIDPipe } from './parse-uuid.pipe';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const param = (data?: string): ArgumentMetadata => ({ type: 'param', data });

async function refusal(value: unknown, data?: string, pipe = new ParseUUIDPipe()) {
  const error = await pipe.transform(value as string, param(data)).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ZodValidationException);
  expect((error as ZodValidationException).getStatus()).toBe(400);
  return describeValidationError((error as ZodValidationException).getZodError());
}

describe('ParseUUIDPipe', () => {
  it('passes a UUID through', async () => {
    await expect(new ParseUUIDPipe().transform(ID, param('id'))).resolves.toBe(ID);
  });

  it.each([['SENTINEL'], [''], [undefined], [['SENTINEL']]])('names the parameter, and never the value, of %p', async (value) => {
    expect(await refusal(value, 'runId')).toEqual({
      message: 'Validation failed: runId: uuid is expected',
      details: { fields: [{ path: 'runId', message: 'uuid is expected', code: 'invalid_uuid' }] },
    });
  });

  it('gives an empty path when the parameter has no name', async () => {
    expect((await refusal('x')).details.fields[0].path).toBe('');
  });

  it('keeps the options of Nest', async () => {
    const optional = new ParseUUIDPipe({ optional: true });
    await expect(optional.transform(undefined as unknown as string, param('id'))).resolves.toBeUndefined();
    await refusal(ID, 'id', new ParseUUIDPipe({ version: '7' }));
  });
});
