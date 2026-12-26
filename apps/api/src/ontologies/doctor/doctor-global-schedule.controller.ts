import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { DoctorScheduleService } from './doctor-schedule.service';
import { DoctorGlobalScheduleSchema, DoctorSchedulePreviewSchema } from './doctor.responses';
import { DoctorSchedulePreviewQueryDto } from './dto/doctor.dto';

/**
 * The check-up schedule of the whole application (TZ.8, #1158): a clock time
 * in a time zone for each of the two. It is changed through the system
 * settings; the switches of one ontology are in `DoctorController`.
 */
@ApiTag('ONTOLOGY_DOCTOR')
@Controller('ontology-doctor/schedule')
export class DoctorGlobalScheduleController {
  constructor(private readonly schedule: DoctorScheduleService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_READ] })
  @ApiOperation({
    summary: 'Get the check-up schedule of all ontologies',
    description:
      '`{ enabled, quick, full }`. Each schedule is a clock time in a time zone, with who changed it last, its next slot and the UTC clock of that slot; `full` also has its weekday in that zone and in UTC.',
  })
  @ApiData(DoctorGlobalScheduleSchema, { description: 'The schedule' })
  @ApiResponse({ status: 403, description: 'Missing system_settings:read' })
  async getGlobalSchedule() {
    return this.schedule.getGlobalSchedule();
  }

  @Get('preview')
  @Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_READ] })
  @ApiOperation({
    summary: 'Preview the next run of a check-up schedule',
    description: 'Computes, without saving, when `time` in `timeZone` runs next: every day, or on `weekday` (0 is Sunday).',
  })
  @ApiData(DoctorSchedulePreviewSchema, { description: 'The next run' })
  @ApiResponse({ status: 400, description: 'Invalid time, time zone or weekday' })
  @ApiResponse({ status: 403, description: 'Missing system_settings:read' })
  async preview(@Query() query: DoctorSchedulePreviewQueryDto) {
    return this.schedule.preview(query);
  }
}
