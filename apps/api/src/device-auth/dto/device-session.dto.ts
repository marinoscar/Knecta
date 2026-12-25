/**
 * DTO representing a device session
 */
export class DeviceSessionDto {
  id!: string;
  userCode!: string;
  status!: string;
  clientInfo?: Record<string, any>;
  createdAt!: string;
  expiresAt!: string;
}

/**
 * Paginated response DTO for device sessions
 */
export class DeviceSessionsResponseDto {
  sessions!: DeviceSessionDto[];
  total!: number;
  page!: number;
  limit!: number;
}
