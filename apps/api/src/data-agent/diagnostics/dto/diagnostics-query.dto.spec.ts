import { ArgumentMetadata } from '@nestjs/common';
import { ZodValidationPipe } from 'nestjs-zod';
import { ChatDiagnosticsQueryDto, MessageDiagnosticsQueryDto } from './diagnostics-query.dto';

/** Query of the diagnostics downloads (DIAG.3, #517), through the pipe the app registers. */
describe('Diagnostics query DTOs', () => {
  const pipe = new ZodValidationPipe();
  const parse = (metatype: any, value: unknown) =>
    pipe.transform(value, { type: 'query', metatype } as ArgumentMetadata);

  const routes = [
    ['message', MessageDiagnosticsQueryDto, ['json', 'md']],
    ['chat', ChatDiagnosticsQueryDto, ['json', 'jsonl', 'md']],
  ] as const;

  describe.each(routes)('%s route', (_name, dto, formats) => {
    it('defaults to json and shareable', () => {
      expect(parse(dto, {})).toEqual({ format: 'json', level: 'shareable' });
    });

    it('accepts every format of the route at both levels', () => {
      for (const format of formats) {
        for (const level of ['shareable', 'full']) {
          expect(parse(dto, { format, level })).toEqual({ format, level });
        }
      }
    });

    it.each([
      { format: 'yaml' },
      { format: 'txt' },
      { format: 'JSON' },
      { format: '' },
      { level: 'public' },
      { level: 'FULL' },
      { level: '' },
      { format: ['json', 'md'] },
    ])('rejects %j', (query) => {
      expect(() => parse(dto, query)).toThrow();
    });
  });

  it('allows jsonl on the chat route only', () => {
    expect(() => parse(MessageDiagnosticsQueryDto, { format: 'jsonl' })).toThrow();
    expect(parse(ChatDiagnosticsQueryDto, { format: 'jsonl' })).toEqual({ format: 'jsonl', level: 'shareable' });
  });
});
