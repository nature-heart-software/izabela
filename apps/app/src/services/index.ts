import axios from 'axios'
import { io } from 'socket.io-client'
import { useSettingsStore } from '@/features/settings/store'
import { decrypt } from '@/utils/security'
import { useSpeechStore } from '@/features/speech/store'
import { registerSharedSecrets } from '../features/session-errors/secrets'

export const socket = io(
  `ws://localhost:${import.meta.env.VITE_SERVER_WS_PORT}`,
  {},
)

const localApiBaseUrl = `http://localhost:${
  import.meta.env.VITE_SERVER_PORT
}/api`

export const localAxiosApi = axios.create({
  baseURL: localApiBaseUrl,
})

export const remoteAxiosApi = axios.create({})

// The universal API key is sent as a bearer token; keep it out of session errors.
registerSharedSecrets(() => {
  const { universalApiKey } = useSettingsStore()
  return universalApiKey ? decrypt(universalApiKey) : undefined
})

export const api = (type?: 'remote' | 'local') => {
  const settingsStore = useSettingsStore()
  const speechStore = useSpeechStore()
  if (type === 'local') return localAxiosApi
  if (speechStore.hasUniversalApiCredentials) {
    remoteAxiosApi.defaults.baseURL = new URL(
      '/api',
      settingsStore.universalApiEndpoint,
    ).toString()
    remoteAxiosApi.defaults.headers.common.Authorization = `Bearer ${decrypt(
      settingsStore.universalApiKey,
    )}`
    return remoteAxiosApi
  }
  return localAxiosApi
}

async function throwIfError(response: Response) {
  if (response.ok) return response
  // Keep the server's explanation (e.g. `{ error: "Your API key is invalid" }`)
  // so session errors can show it; axios exposes the same shape as response.data.
  const text = await response.text().catch(() => '')
  let data: unknown = text
  try {
    data = JSON.parse(text)
  } catch {
    // Plain-text error bodies are kept as-is.
  }
  const message =
    data && typeof data === 'object' && typeof (data as any).error === 'string'
      ? (data as any).error
      : `HTTP error! Status: ${response.status}`
  throw Object.assign(new Error(message), {
    status: response.status,
    response: { status: response.status, data },
  })
}

export const fetchApi = (
  type: 'remote' | 'local',
  endpoint: string,
  options: RequestInit = {},
  region?: string,
) => {
  const settingsStore = useSettingsStore()
  const speechStore = useSpeechStore()
  const headers = new Headers(options.headers)
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const newOptions = {
    ...options,
    headers,
  }
  if (type === 'local') {
    return fetch(
      new URL(`/api${endpoint}`, localApiBaseUrl).toString(),
      newOptions,
    ).then(throwIfError)
  }
  if (speechStore.hasUniversalApiCredentials) {
    headers.set(
      'Authorization',
      `Bearer ${decrypt(settingsStore.universalApiKey)}`,
    )
    const url = new URL(`/api${endpoint}`, settingsStore.universalApiEndpoint)
    if (region && region !== 'auto') url.searchParams.set('region', region)
    return fetch(url.toString(), newOptions).then(throwIfError)
  }
  return fetch(
    new URL(`/api${endpoint}`, localApiBaseUrl).toString(),
    newOptions,
  ).then(throwIfError)
}
