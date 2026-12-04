import { Request, Response } from 'express'

// Non-secret settings that may legitimately appear in messages (e.g. "us-east-1").
const publicCredentialFields = /^(region|location|locale|language)$/i

/** Every credential value the request carried: body credentials and bearer tokens. */
function getRequestSecrets(req?: Request): string[] {
  const secrets = new Set<string>()
  const collect = (value: unknown, key = '', depth = 0) => {
    if (depth > 4) return
    if (typeof value === 'string') {
      if (value.trim().length >= 4 && !publicCredentialFields.test(key))
        secrets.add(value.trim())
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) collect(v, k, depth + 1)
    }
  }
  collect(req?.body?.credentials)
  const authorization = req?.headers?.authorization
  if (typeof authorization === 'string')
    collect(authorization.replace(/^Bearer\s+/i, ''))
  // Longest first so a secret containing another is replaced whole.
  return [...secrets].sort((a, b) => b.length - a.length)
}

/** Remove the request's own credentials from a provider message, wherever they appear. */
export function scrubSecrets(message: string, secrets: string[]) {
  return secrets.reduce(
    (text, secret) => text.split(secret).join('[REDACTED]'),
    message,
  )
}

/**
 * Answer a failed provider call with what the renderer needs to explain it:
 * the provider's message without the request's credentials, its error code
 * and the provider's HTTP status. Provider errors are never logged: messages
 * can echo credentials, and main-process console output is written to disk.
 */
export const handleError = (
  res: Response,
  reason: string,
  error: unknown,
  code: number,
) => {
  // A stream that already started can only be ended; JSON would throw (and get logged).
  if (res.headersSent) return res.end()
  const e = (error ?? {}) as any
  const rawMessage =
    typeof e === 'string' ? e : typeof e.message === 'string' ? e.message : ''
  const message = scrubSecrets(rawMessage, getRequestSecrets(res.req)).trim()
  const errorCode =
    typeof e.code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(e.code)
      ? e.code
      : undefined
  const upstreamStatus = [
    e.$metadata?.httpStatusCode,
    e.statusCode,
    e.status,
    e.response?.status,
  ].find((status) => Number.isInteger(status) && status >= 400 && status < 600)
  return res.status(code || 500).json({
    error: message || reason,
    ...(errorCode && { code: errorCode }),
    ...(upstreamStatus && { status: upstreamStatus }),
  })
}
