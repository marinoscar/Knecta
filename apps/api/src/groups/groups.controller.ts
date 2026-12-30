import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { CreateGroupDto, GroupListQueryDto, SetGroupMembersDto, UpdateGroupDto } from './dto/groups.dto';
import { GroupDetailSchema, GroupPageSchema, GroupSchema } from './groups.responses';
import { GroupsService } from './groups.service';

const NOT_FOUND = { status: 404, description: 'GROUP_NOT_FOUND' };
const NAME_TAKEN = { status: 409, description: 'GROUP_NAME_TAKEN: another group has the name, without regard to letter case' };
const USERS_NOT_FOUND = { status: 422, description: 'USERS_NOT_FOUND (details.userIds): nothing was changed' };

/** ACC.2 (#1376): groups of people, for administrators. Who is in one, and its deletion, needs a web session. */
@ApiTag('GROUPS')
@Controller('groups')
export class GroupsController {
  constructor(private readonly service: GroupsService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.USERS_READ] })
  @ApiOperation({ summary: 'List groups', description: 'By name, each with its first 5 members and how many items are shared with it.' })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Text in the group name' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: 'Default 25, at most 100' })
  @ApiData(GroupPageSchema, { description: 'One page of groups' })
  async list(@Query() query: GroupListQueryDto) {
    return this.service.listGroups(query);
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.USERS_READ] })
  @ApiOperation({ summary: 'Get a group with all its members' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(GroupDetailSchema, { description: 'The group. Disabled people are listed with `isActive: false`.' })
  @ApiResponse(NOT_FOUND)
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getGroup(id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Auth({ permissions: [PERMISSIONS.USERS_WRITE], webSessionOnly: true })
  @ApiOperation({ summary: 'Create a group', description: 'The name has 1 to 80 characters, the description at most 300. At most 500 members in one request; one named twice counts once in the group.' })
  @ApiBody({ type: CreateGroupDto })
  @ApiData(GroupSchema, { status: 201, description: 'The new group, as a row of the list' })
  @ApiResponse(NAME_TAKEN)
  @ApiResponse(USERS_NOT_FOUND)
  async create(@Body() dto: CreateGroupDto, @CurrentUser('id') userId: string) {
    return this.service.createGroup(dto, userId);
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.USERS_WRITE] })
  @ApiOperation({ summary: 'Update the name or description of a group', description: 'A field left out is not changed; `description: null` removes it.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody({ type: UpdateGroupDto })
  @ApiData(GroupSchema, { description: 'The group, as a row of the list' })
  @ApiResponse(NOT_FOUND)
  @ApiResponse(NAME_TAKEN)
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateGroupDto, @CurrentUser('id') userId: string) {
    return this.service.updateGroup(id, dto, userId);
  }

  @Put(':id/members')
  @Auth({ permissions: [PERMISSIONS.USERS_WRITE], webSessionOnly: true })
  @ApiOperation({
    summary: 'Replace the members of a group',
    description: 'The whole list, at most 500: a member who is not in it is removed, and an empty list empties the group. Access through the group follows at the next request of each person.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody({ type: SetGroupMembersDto })
  @ApiData(GroupSchema, { description: 'The group, as a row of the list' })
  @ApiResponse(NOT_FOUND)
  @ApiResponse(USERS_NOT_FOUND)
  async setMembers(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetGroupMembersDto, @CurrentUser('id') userId: string) {
    return this.service.setMembers(id, dto.memberIds, userId);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auth({ permissions: [PERMISSIONS.USERS_WRITE], webSessionOnly: true })
  @ApiOperation({ summary: 'Delete a group', description: 'What was shared with the group is no longer shared with its members, unless they have access another way. The people stay.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse(NOT_FOUND)
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') userId: string): Promise<void> {
    await this.service.deleteGroup(id, userId);
  }
}
