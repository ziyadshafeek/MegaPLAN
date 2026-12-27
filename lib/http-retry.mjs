// Bounded retries for collector downloads (network blips + 429/5xx + timeouts).
import dns from 'node:dns';

const TRANSIENT_RE =
  /ECONNREFUSED|ENETUNREACH|EAI_AGAIN|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|UND_ERR|TimeoutError|fetch failed|network|socket|aborted|AbortError/i;

export const DEFAULT_BACKOFF_MS = [2000, 5000, 15000, 30000];

export function preferIpv4() {
  try {
    dns.setDefaultResultOrder('ipv4first');
  } catch {
    // Older Node or locked DNS order — continue with platform defaults.
  }
}

export function isTransientNetworkError(err) {
  const name = err?.name || err?.cause?.name || '';
  const code = err?.cause?.code || err?.code || '';
  const msg = String(err?.cause?.message || err?.message || err || '');
  return TRANSIENT_RE.test(String(name)) || TRANSIENT_RE.test(String(code)) || TRANSIENT_RE.test(msg);
}

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Run `fn(attempt)` with exponential-ish backoff.
 * `isRetryable(error, attempt)` defaults to transient network errors.
 */
export async function withRetries(
  fn,
  {
    attempts = 4,
    backoffMs = DEFAULT_BACKOFF_MS,
    delay = sleep,
    label = 'request',
    isRetryable = (err) => isTransientNetworkError(err)
  } = {}
) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      last = error;
      const retry = attempt < attempts - 1 && isRetryable(error, attempt);
      if (!retry) throw error;
      const wait = backoffMs[Math.min(attempt, backoffMs.length - 1)];
      console.warn(`${label}: ${error.message || error}; retry in ${wait / 1000}s (${attempt + 1}/${attempts})`);
      await delay(wait);
    }
  }
  throw last;
}

/**
 * Fetch that retries on network errors, timeouts, and selected HTTP statuses.
 *
 * Pass `timeoutMs` (not a pre-built AbortSignal) so each attempt gets a fresh
 * AbortSignal.timeout(...). Reusing one signal makes every retry after a
 * timeout fail immediately.
 */
export async function fetchWithRetries(
  url,
  opts = {},
  {
    fetchImpl = fetch,
    attempts = 4,
    backoffMs = DEFAULT_BACKOFF_MS,
    delay = sleep,
    retryStatuses = [429, 500, 502, 503, 504],
    label = null,
    preferIpv4: wantIpv4 = true,
    timeoutMs = null
  } = {}
) {
  if (wantIpv4) preferIpv4();
  const name = label || String(url).slice(0, 80);
  // Never reuse a caller-built AbortSignal across attempts.
  const { signal: _ignoredSignal, ...restOpts } = opts;
  return withRetries(
    async () => {
      const attemptOpts = { ...restOpts };
      if (timeoutMs != null && timeoutMs > 0) {
        attemptOpts.signal = AbortSignal.timeout(timeoutMs);
      }
      const response = await fetchImpl(url, attemptOpts);
      if (retryStatuses.includes(response.status)) {
        await response.body?.cancel?.();
        throw Object.assign(Error(`HTTP ${response.status} for ${url}`), {
          status: response.status,
          retryable: true
        });
      }
      return response;
    },
    {
      attempts,
      backoffMs,
      delay,
      label: name,
      isRetryable: (err) => err?.retryable === true || isTransientNetworkError(err)
    }
  );
}
