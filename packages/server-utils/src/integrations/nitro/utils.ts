export const INTEGRATION_NAME = 'Nitro' as const;

interface H3HTTPError extends Error {
  status: number;
  cause?: unknown;
}

// Same check as h3's `HTTPError.isError`, so we don't depend on h3.
export function isH3HTTPError(error: unknown): error is H3HTTPError {
  return error instanceof Error && error.name === 'HTTPError' && (error as H3HTTPError).status > 99;
}

/**
 * Skips `HTTPError`s with a 3xx or 4xx status.
 */
export function defaultShouldHandleError(error: unknown): boolean {
  return !(isH3HTTPError(error) && error.status >= 300 && error.status < 500);
}
