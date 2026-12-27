export type ErrorCode =
  | 'invalid_api_key'
  | 'invalid_request'
  | 'rate_limited'
  | 'not_logged_in'
  | 'browser_blocked'
  | 'upstream_error'
  | 'timeout'
  | 'browser_unavailable';

export class PhantomError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly hint?: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class AuthError extends PhantomError {
  constructor() {
    super(401, 'invalid_api_key', 'Missing or invalid API key.');
  }
}

export class BadRequestError extends PhantomError {
  constructor(message: string) {
    super(400, 'invalid_request', message);
  }
}

export class RateLimitError extends PhantomError {
  constructor(message = 'Gemini Web reported a rate/usage limit.') {
    super(429, 'rate_limited', message, 'Wait and retry later, or reduce request frequency.');
  }
}

export class NotLoggedInError extends PhantomError {
  constructor(message = 'Gemini Web is not logged in.') {
    super(502, 'not_logged_in', message, 'Run `npm run login` and complete Google sign-in in the browser window.');
  }
}

export class BrowserBlockedError extends PhantomError {
  constructor(message = 'Google blocked the automated browser session.') {
    super(502, 'browser_blocked', message, 'Try `npm run login`, avoid VPNs, and set HEADLESS=false.');
  }
}

export class UpstreamError extends PhantomError {
  constructor(message: string) {
    super(502, 'upstream_error', message);
  }
}

export class TurnTimeoutError extends PhantomError {
  constructor(timeoutMs: number) {
    super(504, 'timeout', `Gemini did not finish a response within ${Math.round(timeoutMs / 1000)}s.`);
  }
}

export class BrowserUnavailableError extends PhantomError {
  constructor(message: string) {
    super(503, 'browser_unavailable', message, 'Check that Chromium is installed and the profile is not locked by another process.');
  }
}
