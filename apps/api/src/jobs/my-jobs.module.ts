import { Module } from '@nestjs/common';
import { MyJobsController } from './my-jobs.controller';
import { MyJobsService } from './my-jobs.service';

/** Reads only what each job type gives with its registration: it imports none of their modules. */
@Module({ controllers: [MyJobsController], providers: [MyJobsService] })
export class MyJobsModule {}
