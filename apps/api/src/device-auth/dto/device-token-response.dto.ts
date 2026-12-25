/**
 * Response DTO for successful device authorization
 */
export class DeviceTokenResponseDto {
  accessToken!: string;
  refreshToken!: string;
  tokenType!: string;
  expiresIn!: number;
}
