import { ParseUUIDPipe as NestParseUUIDPipe, Injectable, Optional, type ArgumentMetadata, type ParseUUIDPipeOptions } from '@nestjs/common';
import { ZodValidationException } from 'nestjs-zod';
import { ZodError, type ZodIssue } from 'zod';

/** The CLI, installed copies too, recognises a malformed id by this text (`tools/app/src/commands/doctor.ts`). */
const UUID_EXPECTED = 'uuid is expected';

/**
 * Nest's `ParseUUIDPipe`, whose refusal names the parameter: it is answered
 * and logged as any other request that does not validate
 * (`describeValidationError`). Always a 400.
 */
@Injectable()
export class ParseUUIDPipe extends NestParseUUIDPipe {
  constructor(@Optional() options?: Pick<ParseUUIDPipeOptions, 'version' | 'optional'>) {
    super(options);
  }

  async transform(value: string, metadata: ArgumentMetadata): Promise<string> {
    try {
      return await super.transform(value, metadata);
    } catch {
      // `invalid_uuid` is not a code of Zod, which has only `invalid_string`
      const issue = { code: 'invalid_uuid', path: metadata.data ? [metadata.data] : [], message: UUID_EXPECTED };
      throw new ZodValidationException(new ZodError([issue as unknown as ZodIssue]));
    }
  }
}
