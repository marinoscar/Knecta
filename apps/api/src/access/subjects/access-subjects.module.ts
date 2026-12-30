import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AccessSubjectsController } from './access-subjects.controller';
import { AccessSubjectsService } from './access-subjects.service';

/** Apart from the access rules: it reads no grant. */
@Module({
  imports: [PrismaModule],
  controllers: [AccessSubjectsController],
  providers: [AccessSubjectsService],
})
export class AccessSubjectsModule {}
