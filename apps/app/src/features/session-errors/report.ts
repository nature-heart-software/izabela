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
// "Connection error." is the OpenAI SDK's network wrapper; "Internal server error"
// is the local API server's reason when the provider gave no message.
const genericMessage =
  /^(Request failed with status code \d+|HTTP error! Status: \d+|Network Error|Failed to fetch|fetch failed|network error|NetworkError when attempting to fetch resource\.|Connection error\.|Internal server error)$/
export const MAX_ERROR_MESSAGE_LENGTH = 300

// Local paths name the OS user (C:\Users\<name>, /home/<name>, userData) and are never
// needed to act on a provider failure. A path starts at a drive letter, a UNC or extended
// prefix (\\server, \\?\C:\), a home directory or a POSIX user root; host names and URL
// paths never match. Inner segments may contain spaces ("John Doe", "Application Support");
// the last one stops at whitespace and trailing punctuation so the sentence survives.
const pathStart = String.raw`(?:[A-Za-z]:[\\/]+|\\{2,}(?:[?.][\\/]+(?:UNC[\\/]+|[A-Za-z]:[\\/]+)?)?|~[\\/]+|/(?:home|Users|root|tmp|mnt|media|Volumes|run/user|private/var|var/folders)(?:[\\/]+|(?![\w.-])))`
// Inner segments never end in a space, so two paths in one sentence stay separate.
const pathSegment = String.raw`[^\\/\r\n'"\x60<>|?*:]*[^\\/\s'"\x60<>|?*:]`
const pathEnd = String.raw`(?:[^\\/\s'"\x60<>|?*:,;()]*[^\\/\s'"\x60<>|?*:,;().])?`
const pathOutsideWords = String.raw`(?<![\w.:/\\~-])`
// Inside quotes (Node fs errors: "open 'C:\...'") the whole quoted value is the path.
const quotedPath = new RegExp(
  String.raw`(['"\x60])(?:file:[\\/]{2}|${pathOutsideWords}${pathStart})[^'"\x60\r\n<>]*(?=\1)`,
  'g',
)
const fileUrl = /\bfile:[\\/]{2}[^\s'"`<>]*/gi
const localPath = new RegExp(
  `${pathOutsideWords}${pathStart}(?:${pathSegment}[\\\\/]+)*${pathEnd}`,
  'g',
)
// IP addresses locate the user (Google Translate's 429 page names their public IP).
// Loopback stays: it is identical for everyone and tells a local server failure apart.
// Four in-range numbers are treated as an address even when they could be a version: a
// lost version number is harmless, a leaked address is not. Prefixed ("v1.2.3.4") or
// longer dotted values never match.
const octet = String.raw`(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)`
const ipv4 = String.raw`${octet}(?:\.${octet}){3}`
const hextet = '[0-9a-f]{1,4}'
const ipv6Tail = String.raw`(?:(?:${hextet}:){0,5}${ipv4}|${hextet}(?::${hextet}){0,6})`
const ipv6 = String.raw`(?:(?:${hextet}:){7}${hextet}|(?:${hextet}:){6}${ipv4}|${hextet}(?::${hextet}){0,6}::${ipv6Tail}?|::${ipv6Tail})`
const ipAddress = new RegExp(
  String.raw`\[${ipv6}\]|(?<![\w:.])${ipv6}(?![\w:]|\.\w)|(?<![\w.])${ipv4}(?!\w|\.\w)`,
  'gi',
)
const loopback = /^\[?(?:127\.[\d.]+|0\.0\.0\.0|::1?|(?:0{1,4}:){7}0{0,3}1)\]?$/

/** Remove file system paths and IP addresses, which identify the user or their machine. */
function redactLocalDetails(text: string) {
  return text
    .replace(quotedPath, '$1[REDACTED]')
    .replace(fileUrl, '[REDACTED]')
    .replace(localPath, '[REDACTED]')
    .replace(ipAddress, (address) =>
      loopback.test(address) ? address : '[REDACTED]',
    )
}

/**
 * Best-effort redaction of credential-looking values a provider might echo back,
 * and of local paths and IP addresses. The local API server already removes the
 * exact credentials it was sent; this covers providers called directly from the
 * renderer, main-process bridges and remote servers.
 */
export function sanitizeErrorMessage(text: string) {
  const sanitized = redactLocalDetails(text)
    // AWS validation errors echo the rejected input: "Value 'x' at 'identityPoolId'".
    .replace(/\bValue '[^']*' at '/g, "Value '[REDACTED]' at '")
    .replace(/\bValue "[^"]*" at "/g, 'Value "[REDACTED]" at "')
    // Cognito identity pool IDs ("us-east-1:<uuid>").
    .replace(
      /\b[a-z]{2}(?:-[a-z]+)+-\d:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      '[REDACTED]',
    )
    .replace(/\bBearer\s+[\w.~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(
      /\b((?:api[_-]?)?key|token|secret|password|access_token|signature)(["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi,
      '$1$2[REDACTED]',
    )
    .replace(/\b(?:sk|pk|rk|xi)-[\w-]{8,}/g, '[REDACTED]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[REDACTED]')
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
      // SDK errors that keep the parsed response body (ElevenLabsError's
      // `body.detail.message`) instead of echoing it raw in `message`.
      value.body?.detail,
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
      // engine.io's TransportError keeps its underlying failure here.
      value.description,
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
