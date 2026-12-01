import type { App } from 'vue'
import { QueryCache } from 'vue-query'
import { reportProviderError } from '@/features/session-errors/report'
import type { SessionErrorQueryMeta } from '@/features/session-errors/query'

export const sessionQueryOptions = () => ({
  queryClientConfig: {
    queryCache: new QueryCache({
      // Engine queries name their operation and engine via `meta` (see sessionErrorMeta).
      onError: (error, query) => {
        const source = (
          query?.meta as Partial<SessionErrorQueryMeta> | undefined
        )?.sessionError
        reportProviderError(
          error,
          source?.operation ?? 'provider',
          source?.provider,
        )
      },
    }),
  },
})

/** Retain errors from asynchronous renderer work that has no provider-specific handler. */
export const sessionErrorReporting = {
  install(app: App) {
    const previous = app.config.errorHandler
    app.config.errorHandler = (error, instance, info) => {
      reportProviderError(error, 'provider')
      if (previous) previous(error, instance, info)
      else console.error(error)
    }
    const onRejection = (event: PromiseRejectionEvent) =>
      reportProviderError(event.reason, 'provider')
    window.addEventListener('unhandledrejection', onRejection)
    app.onUnmount(() =>
      window.removeEventListener('unhandledrejection', onRejection),
    )
  },
}
