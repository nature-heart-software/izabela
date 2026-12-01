import type { ErrorOperation } from './store'

export interface SessionErrorQueryMeta {
  sessionError: { operation: ErrorOperation; provider: string }
}

/** Query `meta` naming who failed, so the shared query error handler can title the error. */
export const sessionErrorMeta = (
  operation: ErrorOperation,
  provider: string,
): SessionErrorQueryMeta => ({ sessionError: { operation, provider } })
