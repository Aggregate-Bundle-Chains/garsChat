import { ViolationTypes } from 'librechat-data-provider';
import type { Request } from 'express';
import { getBackgroundResponseWorkerRecord } from '~/agents/responses/worker';

/** A non-browser violation can only ban an identified user. */
export function getViolationBanScope(
  type: string,
  userId?: string | null,
): 'none' | 'user' | 'user-and-ip' {
  if (type === ViolationTypes.NON_BROWSER) {
    return userId ? 'user' : 'none';
  }

  return 'user-and-ip';
}

/** Only verified internal requests exempt shared transport addresses from IP bans. */
export function getBanIp(
  req: Pick<Request, 'ip'> & { _isAgentTrigger?: boolean },
): string | undefined {
  return req._isAgentTrigger === true || getBackgroundResponseWorkerRecord(req) != null
    ? undefined
    : req.ip;
}
