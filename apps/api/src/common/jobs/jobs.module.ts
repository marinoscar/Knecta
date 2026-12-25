import { Global, Module } from '@nestjs/common';
import { JobRunner } from './job-runner';

/** One `JobRunner` for the whole API process. */
@Global()
@Module({ providers: [JobRunner], exports: [JobRunner] })
export class JobsModule {}
