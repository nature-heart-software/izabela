// Identifiers only: names, types and codes never carry free text.
const identifier = /^[A-Za-z_$][\w$.-]{0,63}$/

const readIdentifier = (value: unknown) =>
  typeof value === 'string' && identifier.test(value) ? value : undefined

const readCode = (value: unknown) =>
  Number.isInteger(value) ? String(value) : readIdentifier(value)

function describe(error: unknown, depth: number): string {
  if (error === null || error === undefined) return String(error)
  if (typeof error !== 'object') return typeof error
  const e = error as Record<string, any>
  const constructorName = e.constructor?.name
  const name =
    readIdentifier(e.name) ||
    (constructorName !== 'Object' ? readIdentifier(constructorName) : undefined)
  const type = readIdentifier(e.type)
  const code = readCode(e.code) ?? readCode(e.Code)
  const status = [
    e.$metadata?.httpStatusCode,
    e.statusCode,
    e.status,
    e.response?.status,
  ].find((value) => Number.isInteger(value) && value >= 100 && value < 600)
  const parts = [
    name,
    type && type !== name && `type=${type}`,
    code !== undefined && `code=${code}`,
    status !== undefined && `status=${status}`,
    depth < 2 &&
      e.cause !== undefined &&
      e.cause !== error &&
      `cause=(${describe(e.cause, depth + 1)})`,
  ].filter(Boolean)
  return parts.length ? parts.join(' ') : 'object'
}

/**
 * A log-safe summary of a provider or SDK error: its name, type, code, HTTP
 * status and cause, never its message, stack, URL, request config or headers.
 * Main-process console output is written to disk, and provider messages can
 * echo the credentials that were sent.
 */
export function describeErrorForLog(error: unknown) {
  return describe(error, 0)
}
