import type { AllMethods } from '@librechat/data-schemas';

type DeleteAllUserSessions = AllMethods['deleteAllUserSessions'];

/** Runs application cleanup after the session store has accepted a user-wide revocation. */
export function withSessionRevocation(
  deleteAllUserSessions: DeleteAllUserSessions,
  onSessionsRevoked: (userId: string) => void,
): DeleteAllUserSessions {
  return async (user, options) => {
    const result = await deleteAllUserSessions(user, options);
    onSessionsRevoked(typeof user === 'string' ? user : user.userId);
    return result;
  };
}
