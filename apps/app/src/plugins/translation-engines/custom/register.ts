import translationEngineManager from '@/modules/translation-engine-manager'
import { reportProviderError } from '@/features/session-errors/report'
import { ENGINE_ID, ENGINE_NAME } from './shared.ts'
import { store } from './store.ts'
import { defineAsyncComponent } from 'vue'
import axios from 'axios'
import { TranslationEngine } from '@/modules/translation-engine-manager/types.ts'
import { getEndpointUrl } from './endpoint'

const getCredentials: TranslationEngine['getCredentials'] = () => ({
  apiKey:
    store.getProperty('apiKey', true) ||
    import.meta.env.VITE_TRANSLATION_ENGINE_CUSTOM_API_KEY,
  endpoint:
    store.getProperty('endpoint') ||
    import.meta.env.VITE_TRANSLATION_ENGINE_CUSTOM_ENDPOINT,
})
const getTranslationOptions = (voiceLanguage?: string) => {
  return {
    translateFrom: store.getProperty('translateFrom') || undefined,
    translateTo: store.getProperty('translateTo') || voiceLanguage,
  }
}
translationEngineManager.registerEngine(ENGINE_ID, {
  id: ENGINE_ID,
  name: ENGINE_NAME,
  store,
  category: 'other',
  getCredentials,
  hasCredentials() {
    return Object.values(getCredentials()).every(Boolean)
  },
  settingsComponent: defineAsyncComponent(() => import('./NvSettings.vue')),
  getTranslationOptions,
  async translate(text, voiceLanguage) {
    const { translateFrom, translateTo } = getTranslationOptions(voiceLanguage)
    const { endpoint, apiKey } = getCredentials()
    try {
      // Translation only runs when the user enabled it with this engine, so a
      // missing endpoint is reported (as a fixed message) rather than leaving
      // every message silently untranslated.
      const { data } = await axios.post<string>(
        getEndpointUrl(endpoint, 'translate'),
        {
          credentials: {
            apiKey,
          },
          payload: {
            text,
            from: translateFrom,
            to: translateTo,
          },
        },
      )
      return data
    } catch (e) {
      reportProviderError(e, 'translation', ENGINE_ID)
      return text
    }
  },
})
