import { useQuery } from 'vue-query'
import { sessionErrorMeta } from '@/features/session-errors/query'
import { api } from '@/services'
import { LIST_VOICES_QUERY_KEY, ENGINE_ID } from './shared'

export const useListVoicesQuery = () =>
  useQuery(
    LIST_VOICES_QUERY_KEY,
    () =>
      api('local')
        .post('/tts/say/list-voices')
        .then(({ data }) => data),
    { meta: sessionErrorMeta('speech', ENGINE_ID) },
  )
