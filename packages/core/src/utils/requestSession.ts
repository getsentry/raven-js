import type { Scope, SdkProcessingMetadata } from '../scope';

type RequestSession = NonNullable<SdkProcessingMetadata['requestSession']>;

export function getRequestSession(isolationScope: Scope): RequestSession | undefined {
  return isolationScope.getScopeData().sdkProcessingMetadata.requestSession;
}

/** Tracks an error of the request that is still in the event pipeline, so the session waits for it. */
export function addPendingRequestSessionError(isolationScope: Scope, processing: PromiseLike<unknown>): void {
  const requestSession = getRequestSession(isolationScope);
  if (!requestSession) {
    return;
  }

  const pendingErrors = (requestSession.pendingErrors ||= new Set());
  const settle = (): void => {
    pendingErrors.delete(processing);
  };
  pendingErrors.add(processing);
  processing.then(settle, settle);
}
