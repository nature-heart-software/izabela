import sessionErrors, { normalizeProviderId } from './index'
import type { ErrorCategory, ErrorOperation } from './store'
import { getReportSecrets, scrubSecrets } from './secrets'

const connectionCodes = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ECONNABORTED',
  'ERR_NETWORK',
  'UND_ERR_CONNECT_TIMEOUT',
  // An <audio> element that stopped downloading (see modules/izabela/playback-error).
  'MEDIA_ERR_NETWORK',
  14,
])
const subscriptionCodes = new Set([
  'insufficient_quota',
  'subscription_required',
  'subscription_expired',
  'payment_required',
  'billing_hard_limit_reached',
  'quota_exceeded',
])

// Proxied failures (local or remote API servers) only carry the code inside their message.
const connectionMessage =
  /\b(ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNABORTED)\b/
// Transport wrappers that say nothing about the provider's actual failure.
const genericMessage =
  /^(Request failed with status code \d+|HTTP error! Status: \d+|Network Error|Failed to fetch|fetch failed|network error|NetworkError when attempting to fetch resource\.)$/
export const MAX_ERROR_MESSAGE_LENGTH = 300

/**
 * Best-effort redaction of credential-looking values a provider might echo back.
 * The local API server already removes the exact credentials it was sent; this
 * covers providers called directly from the renderer and remote servers.
 */
export function sanitizeErrorMessage(text: string) {
  const sanitized = text
    // AWS validation errors echo the rejected input: "Value 'x' at 'identityPoolId'".
    .replace(/\bValue '[^']*' at '/g, "Value '[redacted]' at '")
    .replace(/\bValue "[^"]*" at "/g, 'Value "[redacted]" at "')
    // Cognito identity pool IDs ("us-east-1:<uuid>").
    .replace(
      /\b[a-z]{2}(?:-[a-z]+)+-\d:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      '[redacted]',
    )
    .replace(/\bBearer\s+[\w.~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(
      /\b((?:api[_-]?)?key|token|secret|password|access_token|signature)(["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi,
      '$1$2[redacted]',
    )
    .replace(/\b(?:sk|pk|rk|xi)-[\w-]{8,}/g, '[redacted]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
  return sanitized.length > MAX_ERROR_MESSAGE_LENGTH
    ? `${sanitized.slice(0, MAX_ERROR_MESSAGE_LENGTH - 1)}…`
    : sanitized
}

/**
 * The provider's own explanation, read from known response shapes only (never
 * headers or request data). Exact `secrets` are removed before pattern redaction.
 */
export function getProviderErrorMessage(
  error: unknown,
  secrets: string[] = [],
): string | undefined {
  const visited = new Set<unknown>()
  function read(value: any, depth = 0): string | undefined {
    if (typeof value === 'string')
      return value.trim() && !genericMessage.test(value.trim())
        ? value
        : undefined
    if (!value || typeof value !== 'object' || depth > 4 || visited.has(value))
      return undefined
    visited.add(value)
    const data = value.response?.data
    for (const candidate of [
      data?.error,
      data?.message,
      data?.detail?.message,
      data?.detail,
      typeof data === 'string' && !/^\s*</.test(data) ? data : undefined,
      value.error,
      value.message,
      value.cause,
    ]) {
      const message = read(candidate, depth + 1)
      if (message) return message
    }
    return undefined
  }
  const message = read(error)
  return message
    ? sanitizeErrorMessage(scrubSecrets(message, secrets)) || undefined
    : undefined
}

/** Only inspect known metadata; never serialize an SDK error or request into UI state. */
export function classifyProviderError(
  error: unknown,
): ErrorCategory | undefined {
  const visited = new Set<unknown>()
  function classify(value: any, depth = 0): ErrorCategory | undefined {
    if (!value || typeof value !== 'object' || depth > 4 || visited.has(value))
      return 'other'
    visited.add(value)
    if (
      value.name === 'AbortError' ||
      value.name === 'CanceledError' ||
      value.code === 'ERR_CANCELED'
    )
      return undefined
    const status =
      value.status ??
      value.statusCode ??
      value.response?.status ??
      value.$metadata?.httpStatusCode
    if (status === 402 || subscriptionCodes.has(value.code))
      return 'subscription'
    if (
      connectionCodes.has(value.code) ||
      (typeof value.message === 'string' &&
        connectionMessage.test(value.message)) ||
      (typeof value.response?.data?.error === 'string' &&
        connectionMessage.test(value.response.data.error)) ||
      (value.name === 'TypeError' &&
        // "network error": a response body stream that dropped mid-download.
        /^(Failed to fetch|fetch failed|network error|NetworkError when attempting to fetch resource\.)$/.test(
          value.message,
        ))
    )
      return 'connection'
    for (const nested of [
      value.cause,
      value.error,
      value.response?.data?.error,
      // The local API server forwards the provider's `code` and `status` here.
      value.response?.data,
    ]) {
      if (!nested) continue
      const category = classify(nested, depth + 1)
      if (category !== 'other') return category
    }
    return 'other'
  }
  return classify(error)
}

/**
 * Keep only a sanitized provider message; request bodies, headers and credentials never cross IPC.
 * The failing engine's registered credentials, shared ones and any `credentials` the caller
 * passes (main-process bridges, which have no engine registry) are removed exactly.
 */
export function reportProviderError(
  error: unknown,
  operation: ErrorOperation,
  provider?: string,
  credentials?: unknown,
) {
  const category = classifyProviderError(error)
  if (!category) return
  const providerId = normalizeProviderId(provider)
  const entry = {
    category,
    operation,
    provider: providerId,
    message: getProviderErrorMessage(
      error,
      getReportSecrets(providerId, credentials),
    ),
  }
  if (typeof window !== 'undefined') {
    void Promise.resolve(window.ElectronSessionErrors.report(entry)).catch(
      () => {},
    )
  } else sessionErrors.report(entry)
}
