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
  items!: DeviceSessionDto[];
  total!: number;
  page!: number;
  pageSize!: number;
  totalPages!: number;
  /** @deprecated `items` */
  sessions!: DeviceSessionDto[];
  /** @deprecated `pageSize` */
  limit!: number;
}
