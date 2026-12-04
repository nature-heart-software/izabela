// Fixed texts: the endpoint can carry credentials (user info, query tokens), so
// session errors never quote it.
export const MISSING_ENDPOINT_MESSAGE =
  'The custom translation endpoint is not set.'
export const INVALID_ENDPOINT_MESSAGE =
  'The custom translation endpoint is not a valid http(s) URL.'
export const INVALID_LANGUAGES_MESSAGE =
  'The custom translation server returned an invalid language list.'

export type Language = {
  id: string
  value?: string
  name: string
  category?: string
}

/** Whether `endpoint` can be requested: a non-empty http(s) URL. */
export function isValidEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || !endpoint.trim()) return false
  try {
    return /^https?:$/.test(new URL(endpoint.trim()).protocol)
  } catch {
    return false
  }
}

/**
 * The URL of `path` on the custom server. A missing or malformed endpoint
 * throws a clear message instead of a JavaScript error from string handling.
 */
export function getEndpointUrl(endpoint: unknown, path: string) {
  if (typeof endpoint !== 'string' || !endpoint.trim())
    throw new Error(MISSING_ENDPOINT_MESSAGE)
  if (!isValidEndpoint(endpoint)) throw new Error(INVALID_ENDPOINT_MESSAGE)
  const base = endpoint.trim()
  return `${base.endsWith('/') ? base.slice(0, -1) : base}/${path}`
}

function parseLanguageList(list: unknown) {
  if (!Array.isArray(list)) throw new Error(INVALID_LANGUAGES_MESSAGE)
  return list.map((language: unknown) => {
    const { id, value, name } = (language ?? {}) as Partial<Language>
    if (
      !language ||
      typeof language !== 'object' ||
      (typeof id !== 'string' && typeof id !== 'number') ||
      typeof name !== 'string'
    )
      throw new Error(INVALID_LANGUAGES_MESSAGE)
    return { ...(language as Language), value: value ?? id }
  })
}

/** The `/languages` response, validated: `{ from: Language[], to: Language[] }`. */
export function parseLanguages(data: unknown) {
  const { from, to } = (data ?? {}) as { from?: unknown; to?: unknown }
  return { from: parseLanguageList(from), to: parseLanguageList(to) }
}
