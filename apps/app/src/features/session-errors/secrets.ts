// Dependency-free so main, preload and renderer bundles can all load it.

type SecretSource = () => unknown

// Non-secret settings that may legitimately appear in messages (e.g. "us-east-1").
const publicCredentialFields = /^(region|location|locale|language)$/i
const engineSources = new Map<string, SecretSource>()
const sharedSources = new Set<SecretSource>()

/** Engines register how to read their current credentials (see engine-manager). */
export function registerEngineSecrets(id: string, source: SecretSource) {
  engineSources.set(id, source)
}

/** Credentials sent with every request, such as the Izabela universal API key. */
export function registerSharedSecrets(source: SecretSource) {
  sharedSources.add(source)
  return () => {
    sharedSources.delete(source)
  }
}

function read(source: SecretSource) {
  try {
    return source()
  } catch {
    return undefined
  }
}

/**
 * Every credential value that could be echoed in a report: the failing engine's
 * (or every engine's when the provider is unknown), shared credentials and any
 * the caller passes. Matches the local API server's rules (see app-server requests.ts).
 */
export function getReportSecrets(provider?: string, credentials?: unknown) {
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
  const engines = provider
    ? [engineSources.get(provider)]
    : [...engineSources.values()]
  for (const source of engines) if (source) collect(read(source))
  for (const source of sharedSources) collect(read(source))
  collect(credentials)
  // Longest first so a secret containing another is replaced whole.
  return [...secrets].sort((a, b) => b.length - a.length)
}

/** Remove exact credential values from a provider message, wherever they appear. */
export function scrubSecrets(message: string, secrets: string[]) {
  return secrets.reduce(
    (text, secret) => text.split(secret).join('[REDACTED]'),
    message,
  )
}
