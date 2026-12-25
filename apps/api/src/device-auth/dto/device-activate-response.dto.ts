/**
 * Response DTO for activation page information
 */
export class DeviceActivateResponseDto {
  verificationUri!: string;
  userCode?: string;
  clientInfo?: Record<string, any>;
  expiresAt?: string;
}
