import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import loadTypescript from '../../../../tests/load-typescript.cjs'

function loadServices(
  hasUniversalApiCredentials = true,
  status = 200,
  body = 'audio',
  secrets = {},
) {
  const calls = []
  const services = loadTypescript(
    fileURLToPath(new URL('./index.ts', import.meta.url)),
    {
      axios: { create: () => ({}) },
      'socket.io-client': { io: () => ({}) },
      '@/features/settings/store': {
        useSettingsStore: () => ({
          universalApiEndpoint: 'https://api.example.test',
          universalApiKey: 'encrypted-test-key',
        }),
      },
      '@/features/speech/store': {
        useSpeechStore: () => ({ hasUniversalApiCredentials }),
      },
      '@/utils/security': { decrypt: () => 'test-key' },
      ...secrets,
    },
    {
      Headers,
      __importMetaEnv: { VITE_SERVER_PORT: '7070' },
      fetch: async (url, options) => {
        calls.push({ url: new URL(url), options })
        return new Response(body, { status })
      },
    },
  )
  return { ...services, calls }
}

test('HTTP failures retain the status needed to distinguish payment from arbitrary forbidden responses', async () => {
  for (const status of [401, 402, 403, 429, 503]) {
    const { fetchApi } = loadServices(true, status)
    await assert.rejects(
      fetchApi('remote', '/tts/openai/synthesize-speech'),
      (error) => error.status === status,
    )
  }
})

test('HTTP failures keep the API server error message for session errors', async () => {
  const { fetchApi } = loadServices(
    true,
    401,
    JSON.stringify({ error: 'Your API key is invalid or has expired.' }),
  )
  await assert.rejects(
    fetchApi('remote', '/tts/izabela/synthesize-speech'),
    (error) =>
      error.message === 'Your API key is invalid or has expired.' &&
      error.status === 401 &&
      error.response.data.error === error.message,
  )
  const plain = loadServices(true, 503, '<html>Unavailable</html>')
  await assert.rejects(
    plain.fetchApi('remote', '/tts/izabela/synthesize-speech'),
    (error) => error.message === 'HTTP error! Status: 503',
  )
})

test('remote synthesis forwards an explicit region in the gateway query', async () => {
  const { fetchApi, calls } = loadServices()
  const body = JSON.stringify({ payload: { text: 'hello' } })
  await fetchApi(
    'remote',
    '/tts/amazon-polly/synthesize-speech/stream',
    {
      method: 'POST',
      body,
    },
    'eu-west-2',
  )
  assert.equal(calls[0].url.searchParams.get('region'), 'eu-west-2')
  assert.equal(calls[0].url.searchParams.has('apiKey'), false)
  assert.equal(calls[0].options.headers.get('Authorization'), 'Bearer test-key')
  assert.equal(calls[0].options.body, body)
})

test('omitted, empty and Auto regions preserve automatic remote routing', async () => {
  for (const region of [undefined, '', 'auto']) {
    const { fetchApi, calls } = loadServices()
    await fetchApi('remote', '/tts/izabela/synthesize-speech', {}, region)
    assert.equal(calls[0].url.searchParams.has('region'), false)
  }
})

test('local requests and the no-membership fallback never send a region override', async () => {
  for (const [type, authenticated] of [
    ['local', true],
    ['remote', false],
  ]) {
    const { fetchApi, calls } = loadServices(authenticated)
    await fetchApi(type, '/tts/amazon-polly/synthesize-speech', {}, 'eu-west-2')
    assert.equal(calls[0].url.origin, 'http://localhost:7070')
    assert.equal(calls[0].url.search, '')
  }
})

test('the universal API key sent as a bearer token is registered for session error scrubbing', () => {
  const sources = []
  loadServices(true, 200, 'audio', {
    '../features/session-errors/secrets': {
      registerSharedSecrets: (source) => sources.push(source),
    },
  })
  assert.equal(sources.length, 1)
  assert.equal(sources[0](), 'test-key')
})
