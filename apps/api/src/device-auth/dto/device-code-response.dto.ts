/**
 * Response DTO for device code generation
 * Follows RFC 8628 specification
 */
export class DeviceCodeResponseDto {
  deviceCode!: string;
  userCode!: string;
  verificationUri!: string;
  verificationUriComplete!: string;
  expiresIn!: number;
  interval!: number;
}
