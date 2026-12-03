import type { ErrorOperation } from './store'

// A type alias (not an interface) so it satisfies vue-query's Record-based QueryMeta.
export type SessionErrorQueryMeta = {
  sessionError: { operation: ErrorOperation; provider: string }
}

/** Query `meta` naming who failed, so the shared query error handler can title the error. */
export const sessionErrorMeta = (
  operation: ErrorOperation,
  provider: string,
): SessionErrorQueryMeta => ({ sessionError: { operation, provider } })
