import mongoose, { Schema } from 'mongoose';
import { ISession } from '~/types';

const sessionSchema: Schema<ISession> = new Schema({
  refreshTokenHash: {
    type: String,
    required: true,
  },
  expiration: {
    type: Date,
    required: true,
    expires: 0,
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  tenantId: {
    type: String,
    index: true,
  },
  /** The refresh token this session rotated away from, honoured until `previousRefreshTokenExpiresAt`. */
  previousRefreshTokenHash: {
    type: String,
  },
  previousRefreshTokenExpiresAt: {
    type: Date,
  },
});

sessionSchema.index({ user: 1, refreshTokenHash: 1 }, { unique: true });
/** `deleteSession({ refreshToken })` has no user in its filter, so the compound index above cannot serve it. */
sessionSchema.index({ refreshTokenHash: 1 });
/** Logout with a just-rotated cookie deletes by the previous hash. */
sessionSchema.index({ previousRefreshTokenHash: 1 }, { sparse: true });

export default sessionSchema;
