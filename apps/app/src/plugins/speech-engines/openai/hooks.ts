import { Ref } from 'vue'
import { useQuery, UseQueryOptions } from 'vue-query'
import { sessionErrorMeta } from '@/features/session-errors/query'
import { api } from '@/services'
import {
  LIST_VOICES_QUERY_KEY,
  LIST_MODELS_QUERY_KEY,
  ENGINE_ID,
} from './shared'
import { engine } from './register.ts'
import { getProperty, setProperty } from './store.ts'
import { getVoiceId, preferredDefaultVoiceId } from './shared.ts'

export const useListModelsQuery = (
  params: Ref<{ credentials: ReturnType<typeof engine.getCredentials> }>,
  options?: UseQueryOptions,
) =>
  useQuery<any>(
    LIST_MODELS_QUERY_KEY,
    () =>
      api('local')
        .post('/tts/openai/list-models', params.value)
        .then(({ data }) => data),
    { ...options, meta: sessionErrorMeta('speech', ENGINE_ID) },
  )

export const useListVoicesQuery = (
  params: Ref<{
    credentials: ReturnType<typeof engine.getCredentials>
    model?: string
  }>,
  options?: UseQueryOptions,
) =>
  useQuery<any>(
    LIST_VOICES_QUERY_KEY,
    () =>
      api('local')
        .post('/tts/openai/list-voices', params.value)
        .then(({ data }) => data),
    {
      ...options,
      meta: sessionErrorMeta('speech', ENGINE_ID),
      onSuccess(data) {
        if (Array.isArray(data)) {
          const selectedVoice = getProperty('selectedVoice')
          const defaultVoice =
            data.find(
              (voice) => getVoiceId(voice) === preferredDefaultVoiceId,
            ) || data[0]
          if (!selectedVoice) {
            setProperty('selectedVoice', defaultVoice)
          } else {
            const updatedVoice = data.find(
              (voice) => getVoiceId(voice) === getVoiceId(selectedVoice),
            )
            setProperty('selectedVoice', updatedVoice || defaultVoice)
          }
        }
      },
    },
  )
