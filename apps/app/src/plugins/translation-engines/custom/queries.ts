import { useQuery } from 'vue-query'
import { sessionErrorMeta } from '@/features/session-errors/query'
import axios from 'axios'
import { store } from './store'
import { ENGINE_ID } from './shared.ts'
import { computed, getCurrentScope, onScopeDispose, ref, watch } from 'vue'
import { getEndpointUrl, isValidEndpoint, parseLanguages } from './endpoint'

/**
 * The settings inputs write the endpoint and key on every keystroke. The
 * language list only follows them once they stop changing for this long, so
 * typing does not send (and report the failure of) a request per keystroke.
 */
export const LANGUAGES_SETTLE_DELAY = 1000

export const getLanguagesQueryKey = () => [ENGINE_ID, 'get-languages']
export const useGetLanguagesQuery = () => {
  // The query key holds the encrypted API key only, never plaintext.
  const read = () => ({
    endpoint: store.getProperty('endpoint'),
    apiKey: store.getProperty('apiKey'),
    decryptedApiKey: store.getProperty('apiKey', true),
  })
  const settled = ref(read())
  let timer: ReturnType<typeof setTimeout> | undefined
  watch(
    [() => store.getProperty('endpoint'), () => store.getProperty('apiKey')],
    () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        settled.value = read()
      }, LANGUAGES_SETTLE_DELAY)
    },
    { flush: 'sync' },
  )
  if (getCurrentScope()) onScopeDispose(() => clearTimeout(timer))
  return useQuery({
    meta: sessionErrorMeta('translation', ENGINE_ID),
    queryKey: computed(() => [
      ...getLanguagesQueryKey(),
      settled.value.endpoint,
      settled.value.apiKey,
    ]),
    queryFn: async () => {
      const { data } = await axios.post<unknown>(
        getEndpointUrl(settled.value.endpoint, 'languages'),
        {
          credentials: {
            apiKey: settled.value.decryptedApiKey,
          },
        },
      )
      return parseLanguages(data)
    },
    // A missing or half-typed endpoint means the engine is not configured yet;
    // translation reports it when a message is actually translated.
    enabled: computed(() => isValidEndpoint(settled.value.endpoint)),
  })
}
