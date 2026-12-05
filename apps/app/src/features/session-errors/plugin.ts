import { QueryCache } from 'vue-query'
import { reportProviderError } from '@/features/session-errors/report'
import type { SessionErrorQueryMeta } from '@/features/session-errors/query'

/**
 * Session errors cover network and provider failures only. Engine queries opt
 * in by naming their operation and engine via `meta` (see sessionErrorMeta);
 * other query failures and general application errors are not reported.
 */
export const sessionQueryOptions = () => ({
  queryClientConfig: {
    queryCache: new QueryCache({
      onError: (error, query) => {
        const source = (
          query?.meta as Partial<SessionErrorQueryMeta> | undefined
        )?.sessionError
        if (!source) return
        reportProviderError(error, source.operation, source.provider)
      },
    }),
  },
})
