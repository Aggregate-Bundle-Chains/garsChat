import type { Document, Types } from 'mongoose';

export interface ISession extends Document {
  refreshTokenHash: string;
  expiration: Date;
  user: Types.ObjectId;
  tenantId?: string;
  previousRefreshTokenHash?: string;
  previousRefreshTokenExpiresAt?: Date;
}

export interface GenerateRefreshTokenOptions {
  /**
   * How long the refresh token being replaced stays valid after a rotation, so a
   * concurrent refresh that raced with the same cookie can still be answered.
   * `0` retires it immediately. Default: `DEFAULT_REFRESH_ROTATION_GRACE_MS`.
   */
  rotationGraceMs?: number;
}

export interface CreateSessionOptions {
  expiration?: Date;
  /** Duration in milliseconds for session expiry. Default: 7 days */
  expiresIn?: number;
}

export interface UpsertSessionOptions {
  expiration: Date;
  tenantId?: string;
}

export interface SessionSearchParams {
  refreshToken?: string;
  userId?: string;
  sessionId?: string | { sessionId: string };
}

export interface SessionQueryOptions {
  lean?: boolean;
}

export interface DeleteSessionParams {
  refreshToken?: string;
  sessionId?: string;
}

export interface DeleteAllSessionsOptions {
  excludeCurrentSession?: boolean;
  currentSessionId?: string;
}

export interface SessionResult {
  session: Partial<ISession>;
  refreshToken: string;
}

export interface SignPayloadParams {
  payload: Record<string, unknown>;
  secret?: string;
  expirationTime: number;
}
