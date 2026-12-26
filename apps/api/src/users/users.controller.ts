import {
  Controller,
  Get,
  Patch,
  Post,
  Put,
  Param,
  Query,
  Body,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
  ApiBody,
} from '@nestjs/swagger';

import { UsersService } from './users.service';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { UserListQueryDto } from './dto/user-list-query.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateUserRolesDto } from './dto/update-user-roles.dto';
import { CreateUserDto, InviteUserDto, SetUserPasswordDto } from './dto/admin-users.dto';
import { PasswordEnabledGuard } from '../auth/password/password-enabled.guard';
import { SsoEnabledGuard } from './sso-enabled.guard';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { GeneratedPasswordSchema, UpdatedUserSchema, UserDetailSchema, UserInvitationSchema, UserListItemSchema, UserPageSchema } from './users.responses';

@ApiTag('USERS')
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.USERS_READ] })
  @ApiOperation({ summary: 'List users and pending invitations' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'role', required: false, type: String })
  @ApiQuery({ name: 'isActive', required: false, type: Boolean })
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'disabled', 'invited'] })
  @ApiQuery({ name: 'sortBy', required: false, enum: ['email', 'createdAt', 'updatedAt'] })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'] })
  @ApiData(UserPageSchema, { description: 'Paginated user list. Each row has signInMethods, passwordStatus (none|set|must_change|locked), ' +
      'status (active|disabled|invited) and lockedUntil. Pending invitations follow the users as rows ' +
      "with status 'invited' and id 'invite:<allowlistId>'." })
  async listUsers(@Query() query: UserListQueryDto) {
    return this.usersService.listUsers(query);
  }

  // ===========================================================================
  // Administrator account and password actions (AUTH.5, epic #381).
  // Web session only: a personal access token gets 403. The password routes
  // answer 404 while password sign-in is off (#477; PasswordEnabledGuard runs
  // first, like a route that does not exist).
  // ===========================================================================

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Auth({ permissions: [PERMISSIONS.USERS_WRITE], webSessionOnly: true })
  @UseGuards(PasswordEnabledGuard)
  @ApiOperation({
    summary: 'Add a user with an email and password',
    description:
      'Adds the email to the allowlist when missing (marked claimed), creates the user with the role, ' +
      'the local identity and the password. mustChange (default true) makes the user choose a new ' +
      'password at first sign-in. The password is never returned.',
  })
  @ApiBody({ type: CreateUserDto })
  @ApiData(UserListItemSchema, { status: 201, description: 'The new user as a users-list row' })
  @ApiResponse({ status: 400, description: 'PASSWORD_POLICY or INVALID_ROLE' })
  @ApiResponse({ status: 403, description: 'WEB_SESSION_REQUIRED: a personal access token was used; or insufficient permissions' })
  @ApiResponse({ status: 404, description: 'Password sign-in is off' })
  @ApiResponse({ status: 409, description: 'USER_EXISTS' })
  async createUser(@Body() dto: CreateUserDto, @CurrentUser('id') adminUserId: string) {
    return this.usersService.createUserWithPassword(dto, adminUserId);
  }

  @Post('invitations')
  @HttpCode(HttpStatus.CREATED)
  @Auth({ permissions: [PERMISSIONS.USERS_WRITE], webSessionOnly: true })
  @UseGuards(SsoEnabledGuard)
  @ApiOperation({
    summary: 'Invite a single sign-on account with a role',
    description:
      'Adds the email to the allowlist with the role the user gets at first single sign-on. ' +
      'No user and no password are created. Available whenever Google or Microsoft is configured.',
  })
  @ApiBody({ type: InviteUserDto })
  @ApiData(UserInvitationSchema, { status: 201, description: "{ id: 'invite:<allowlistId>', email, role, status: 'invited' }" })
  @ApiResponse({ status: 400, description: 'INVALID_ROLE' })
  @ApiResponse({ status: 403, description: 'WEB_SESSION_REQUIRED: a personal access token was used; or insufficient permissions' })
  @ApiResponse({ status: 404, description: 'No single sign-on provider is configured' })
  @ApiResponse({ status: 409, description: 'USER_EXISTS' })
  async inviteUser(@Body() dto: InviteUserDto, @CurrentUser('id') adminUserId: string) {
    return this.usersService.inviteUser(dto, adminUserId);
  }

  @Post('password/generate')
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.USERS_WRITE], webSessionOnly: true })
  @UseGuards(PasswordEnabledGuard)
  @ApiOperation({
    summary: 'Generate a password that passes the policy',
    description: 'Returns one generated password. Nothing is stored or logged.',
  })
  @ApiData(GeneratedPasswordSchema, { description: '{ password }' })
  @ApiResponse({ status: 404, description: 'Password sign-in is off' })
  async generatePassword() {
    return this.usersService.generatePassword();
  }

  @Put(':id/password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auth({ permissions: [PERMISSIONS.USERS_WRITE], webSessionOnly: true })
  @UseGuards(PasswordEnabledGuard)
  @ApiOperation({
    summary: "Set a user's password",
    description:
      'Sets or replaces the password (also for a single sign-on user without one), clears the lock ' +
      'and the failure count, and signs the user out of every device. Not for your own account.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody({ type: SetUserPasswordDto })
  @ApiResponse({ status: 204, description: 'Password set' })
  @ApiResponse({ status: 400, description: 'PASSWORD_POLICY, or USE_CHANGE_PASSWORD for your own account' })
  @ApiResponse({ status: 404, description: 'Unknown user, or password sign-in is off' })
  async setPassword(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetUserPasswordDto,
    @CurrentUser('id') adminUserId: string,
  ): Promise<void> {
    await this.usersService.setPassword(id, dto, adminUserId);
  }

  @Post(':id/unlock')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auth({ permissions: [PERMISSIONS.USERS_WRITE], webSessionOnly: true })
  @UseGuards(PasswordEnabledGuard)
  @ApiOperation({ summary: 'Unlock a locked account' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Lock and failure count cleared' })
  @ApiResponse({ status: 404, description: 'Unknown user, or password sign-in is off' })
  @ApiResponse({ status: 409, description: 'NO_PASSWORD' })
  async unlock(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') adminUserId: string,
  ): Promise<void> {
    await this.usersService.unlock(id, adminUserId);
  }

  @Post(':id/require-password-change')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auth({ permissions: [PERMISSIONS.USERS_WRITE], webSessionOnly: true })
  @UseGuards(PasswordEnabledGuard)
  @ApiOperation({
    summary: 'Require a new password at next sign-in',
    description: 'Also signs the user out of every device.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Marked; refresh tokens revoked' })
  @ApiResponse({ status: 404, description: 'Unknown user, or password sign-in is off' })
  @ApiResponse({ status: 409, description: 'NO_PASSWORD' })
  async requirePasswordChange(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') adminUserId: string,
  ): Promise<void> {
    await this.usersService.requirePasswordChange(id, adminUserId);
  }

  @Post(':id/sessions/revoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auth({ permissions: [PERMISSIONS.USERS_WRITE], webSessionOnly: true })
  @ApiOperation({
    summary: 'Sign a user out of every device',
    description: "Revokes all of the user's refresh tokens. Any sign-in method.",
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Refresh tokens revoked' })
  @ApiResponse({ status: 404, description: 'Unknown user' })
  async revokeSessions(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') adminUserId: string,
  ): Promise<void> {
    await this.usersService.revokeSessions(id, adminUserId);
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.USERS_READ] })
  @ApiOperation({ summary: 'Get a user' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(UserDetailSchema, { description: 'User details' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async getUserById(@Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.getUserById(id);
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.USERS_READ, PERMISSIONS.USERS_WRITE] })
  @ApiOperation({
    summary: 'Update a user',
    description: 'dailyTokenCap is the most AI tokens the user may use in a UTC day; null removes it. A change takes effect at once.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(UpdatedUserSchema, { description: 'Updated user' })
  @ApiResponse({ status: 404, description: 'User not found' })
  @ApiResponse({ status: 403, description: 'Cannot deactivate self' })
  async updateUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserDto,
    @CurrentUser('id') adminUserId: string,
  ) {
    return this.usersService.updateUser(id, dto, adminUserId);
  }

  @Put(':id/roles')
  @Auth({ permissions: [PERMISSIONS.RBAC_MANAGE] })
  @ApiOperation({ summary: 'Replace the roles of a user' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(UserDetailSchema, { description: 'Updated user with new roles' })
  @ApiResponse({ status: 404, description: 'User not found' })
  @ApiResponse({ status: 400, description: 'Invalid role names' })
  @ApiResponse({ status: 403, description: 'Cannot remove own admin role' })
  async updateUserRoles(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserRolesDto,
    @CurrentUser('id') adminUserId: string,
  ) {
    return this.usersService.updateUserRoles(id, dto, adminUserId);
  }
}
