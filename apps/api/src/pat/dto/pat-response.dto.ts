/** Returned once, at creation: the only response that carries the raw token. */
export class CreatedPatResponseDto {
  token!: string;
  id!: string;
  name!: string;
  tokenPrefix!: string;
  expiresAt!: string;
  createdAt!: string;
}

/** A token in the caller's list: never the hash or the raw token. */
export class PatListItemDto {
  id!: string;
  name!: string;
  tokenPrefix!: string;
  durationValue!: number;
  durationUnit!: string;
  expiresAt!: Date;
  lastUsedAt!: Date | null;
  createdAt!: Date;
  revokedAt!: Date | null;
}
