/** Stable codes for desktop bridge failures. Messages are user-safe; they never echo file contents. */
const BridgeErrorCodes = Object.freeze({
  NOT_CONNECTED: 'DESKTOP_NOT_CONNECTED',
  DISCONNECTED: 'DESKTOP_DISCONNECTED',
  TIMEOUT: 'DESKTOP_TIMEOUT',
  CANCELLED: 'DESKTOP_CALL_CANCELLED',
  REMOTE_ERROR: 'DESKTOP_REMOTE_ERROR',
  BAD_RESPONSE: 'DESKTOP_BAD_RESPONSE',
  TOO_LARGE: 'DESKTOP_REQUEST_TOO_LARGE',
  BUSY: 'DESKTOP_BUSY',
  /** Redis mode: shared state or the owning instance could not be reached. */
  UNAVAILABLE: 'DESKTOP_BRIDGE_UNAVAILABLE',
});

const NOT_CONNECTED_MESSAGE =
  'No gars bot desktop is connected for this account. Open the desktop app and sign in.';
const DISCONNECTED_MESSAGE = 'desktop disconnected; result unknown, check the file before retrying';
const UNAVAILABLE_MESSAGE =
  'The desktop bridge is temporarily unavailable on the server. Try again shortly.';

class DesktopBridgeError extends Error {
  /**
   * @param {string} code - One of `BridgeErrorCodes`
   * @param {string} message - User-safe message
   */
  constructor(code, message) {
    super(message);
    this.name = 'DesktopBridgeError';
    this.code = code;
  }
}

/** WebSocket close codes used by the bridge (4000-4999 is the application range). */
const CloseCodes = Object.freeze({
  SHUTDOWN: 1001,
  /** Redis mode: the shared owner record could not be written. */
  INTERNAL: 1011,
  REPLACED: 4001,
  AUTH: 4003,
  POLICY: 4008,
});

module.exports = {
  CloseCodes,
  BridgeErrorCodes,
  DesktopBridgeError,
  DISCONNECTED_MESSAGE,
  NOT_CONNECTED_MESSAGE,
  UNAVAILABLE_MESSAGE,
};
