/**
 * Network helpers shared by the engine and the map: time limits on requests,
 * and errors that tell a passing network failure from data that does not exist.
 */

/** A request failed for a reason that may pass: no or weak signal, a timeout, a server error. */
export class NetworkError extends Error {
  constructor(message = 'Download failed: weak or no connection. Try again.') {
    super(message);
    this.name = 'NetworkError';
  }
}

/** The server says the file does not exist (404/403): outside coverage, nothing to retry. */
export class MissingFileError extends Error {
  constructor(url: string, status: number) {
    super(`Not found (${status}): ${url}`);
    this.name = 'MissingFileError';
  }
}

/**
 * An AbortSignal that fires after `ms`, or when `parent` fires. Call `clear()`
 * when the request is done so the timer does not linger.
 */
export function timeoutSignal(ms: number, parent?: AbortSignal): { signal: AbortSignal; clear: () => void; timedOut: () => boolean } {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(new NetworkError('Request timed out: weak or no connection.')); }, ms);
  const onParent = () => ctrl.abort(parent!.reason);
  if (parent) {
    if (parent.aborted) ctrl.abort(parent.reason);
    else parent.addEventListener('abort', onParent, { once: true });
  }
  return {
    signal: ctrl.signal,
    clear: () => { clearTimeout(timer); parent?.removeEventListener('abort', onParent); },
    timedOut: () => timedOut,
  };
}

export const isAbort = (e: unknown) => e instanceof Error && e.name === 'AbortError';
