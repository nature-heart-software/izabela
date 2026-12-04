import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import azureSdk from 'microsoft-cognitiveservices-speech-sdk'
import loadTypescript from '../../../../../../tests/load-typescript.cjs'

const source = (path) =>
  fileURLToPath(new URL(`../../../${path}`, import.meta.url))
const KEY = 'azure-fixture-subscription-key-0042'
const REGION = 'westeurope'
const settle = () => new Promise((resolve) => setImmediate(resolve))

/**
 * Microsoft Speech SDK 1.53 in Node, as observed with a rejected key, an
 * unknown region and a refused connection: only a generic
 * "ConnectionErrorEvent" is raised, neither `canceled` nor a
 * recognizeOnceAsync callback ever fires, and AudioConfig.close() throws
 * because PushAudioInputStreamImpl.turnOff() returns undefined.
 */
function azure153(t, { fetch }) {
  const entries = []
  const timers = []
  const state = {
    listeners: [],
    detached: 0,
    recognizerCloses: 0,
    audioConfigCloses: 0,
    speechConfigCloses: 0,
    fetches: [],
  }
  const sdk = {
    CancellationReason: azureSdk.CancellationReason,
    CancellationErrorCode: azureSdk.CancellationErrorCode,
    ResultReason: azureSdk.ResultReason,
    SpeechConfig: {
      fromSubscription: () => ({
        close() {
          state.speechConfigCloses++
        },
      }),
    },
    AudioInputStream: {
      createPushStream: () => ({ write() {}, close() {} }),
    },
    AudioConfig: {
      fromStreamInput: () => ({
        close() {
          state.audioConfigCloses++
          const turnOff = undefined
          return turnOff.then(() => {})
        },
      }),
    },
    SpeechRecognizer: class {
      internalData = {
        connectionEvents: {
          attach(listener) {
            state.listeners.push(listener)
            return {
              detach() {
                state.detached++
                return Promise.resolve()
              },
            }
          },
        },
      }
      recognizeOnceAsync() {}
      close() {
        state.recognizerCloses++
      }
    },
  }
  const { reportProviderError } = loadTypescript(
    source('features/session-errors/report.ts'),
    {
      './index': {
        __esModule: true,
        default: { report: (entry) => entries.push(entry) },
        normalizeProviderId: (value) => value,
      },
    },
  )
  const create = loadTypescript(
    source(
      'plugins/speech-recognition-engines/microsoft-azure/recognition.node.ts',
    ),
    {
      'microsoft-cognitiveservices-speech-sdk': sdk,
      '@/features/session-errors/report': { reportProviderError },
      '@/features/settings/store': {
        useSettingsStore: () => ({ speechInputLanguage: 'en-US' }),
      },
      './register.node.ts': {
        hasCredentials: () => true,
        getCredentials: () => ({ apiKey: KEY, region: REGION }),
      },
    },
    {
      fetch: (...args) => {
        state.fetches.push(args)
        return fetch(...args)
      },
      AbortSignal,
      setTimeout: (callback, delay) => {
        timers.push({ callback, delay })
        return timers.length
      },
      clearTimeout() {},
    },
  ).default
  const transcripts = []
  let handlers
  const engine = create({
    useRecording(value) {
      handlers = value
      return {
        startPumping() {},
        stopPumping() {},
        resolve: (text) => transcripts.push(text),
      }
    },
  })
  engine.startStream()
  return {
    engine,
    entries,
    state,
    timers,
    transcripts,
    end: () => handlers.onEnded(),
    connectionError: () =>
      state.listeners.forEach((listener) =>
        listener({
          name: 'ConnectionErrorEvent',
          message: 'Received network error or non-101 status code.',
        }),
      ),
  }
}

const assertCleanedUp = (f) => {
  assert.equal(f.state.recognizerCloses, 1)
  assert.equal(f.state.audioConfigCloses, 1)
  assert.equal(f.state.detached, 1)
  assert.doesNotThrow(() => f.engine.cleanup())
  assert.equal(f.state.speechConfigCloses, 1)
}

test('Azure 1.53: a rejected key is reported once, promptly, with the provider reason', async (t) => {
  const reason =
    'Access denied due to invalid subscription key or wrong API endpoint.'
  const f = azure153(t, {
    fetch: async () =>
      new Response(
        JSON.stringify({ error: { code: '401', message: reason } }),
        {
          status: 401,
        },
      ),
  })
  f.connectionError()
  f.connectionError()
  await settle()
  // Entries come from the vm realm; compare their plain values.
  assert.deepEqual(JSON.parse(JSON.stringify(f.entries)), [
    {
      category: 'other',
      operation: 'speech-recognition',
      provider: loadTypescript(
        source('plugins/speech-recognition-engines/microsoft-azure/shared.ts'),
      ).ENGINE_ID,
      message: reason,
    },
  ])
  // Reported before (and without) the 60 s result timeout.
  assert.equal(f.timers.length, 0)
  assert.equal(f.state.fetches.length, 1)
  const [url, init] = f.state.fetches[0]
  assert.equal(
    url,
    `https://${REGION}.api.cognitive.microsoft.com/sts/v1.0/issueToken`,
  )
  assert.equal(init.headers['Ocp-Apim-Subscription-Key'], KEY)
  assert.deepEqual(f.transcripts, [''])
  assertCleanedUp(f)
})

for (const code of ['ENOTFOUND', 'ECONNREFUSED']) {
  test(`Azure 1.53: ${code} is reported once as a connection failure`, async (t) => {
    const f = azure153(t, {
      fetch: async () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error(`getaddrinfo ${code}`), { code }),
        })
      },
    })
    f.connectionError()
    await settle()
    assert.equal(f.entries.length, 1)
    assert.equal(f.entries[0].category, 'connection')
    assert.match(f.entries[0].message, new RegExp(code))
    assert.ok(!f.entries[0].message.includes(KEY))
    assertCleanedUp(f)
  })
}

test('Azure 1.53: provider messages echoing the key or its wss URL are scrubbed', async (t) => {
  const f = azure153(t, {
    fetch: async () =>
      new Response(
        JSON.stringify({
          error: {
            message: `Key ${KEY} rejected for wss://${REGION}.stt.speech.microsoft.com/speech?Ocp-Apim-Subscription-Key=${KEY}`,
          },
        }),
        { status: 403 },
      ),
  })
  f.connectionError()
  await settle()
  assert.equal(f.entries.length, 1)
  assert.equal(f.entries[0].category, 'other')
  assert.ok(!f.entries[0].message.includes(KEY), f.entries[0].message)
  assertCleanedUp(f)
})

test('Azure 1.53: the result timeout reports once even though AudioConfig.close() throws', async (t) => {
  const f = azure153(t, {
    fetch: async () => assert.fail('no connection error, no probe'),
  })
  f.end()
  assert.equal(f.timers.length, 1)
  assert.equal(f.timers[0].delay, 60000)
  assert.doesNotThrow(() => f.timers[0].callback())
  assert.equal(f.entries.length, 1)
  // No result is not evidence of a connection problem.
  assert.equal(f.entries[0].category, 'other')
  assert.equal(f.entries[0].message, 'No transcription was received.')
  assert.deepEqual(f.transcripts, [''])
  assertCleanedUp(f)
})

test('Azure 1.53: engine teardown closes everything despite the throwing AudioConfig', (t) => {
  const f = azure153(t, {
    fetch: async () => assert.fail('no probe on teardown'),
  })
  assert.doesNotThrow(() => f.engine.cleanup())
  assert.equal(f.entries.length, 0)
  assert.equal(f.state.recognizerCloses, 1)
  assert.equal(f.state.audioConfigCloses, 1)
  assert.equal(f.state.speechConfigCloses, 1)
  // A connection error arriving after teardown stays silent.
  f.connectionError()
  assert.equal(f.state.fetches.length, 0)
})

test('Azure 1.53: the real AudioConfig.close() still throws, so cleanup must guard it', () => {
  const audioConfig = azureSdk.AudioConfig.fromStreamInput(
    azureSdk.AudioInputStream.createPushStream(),
  )
  assert.throws(() => audioConfig.close(), TypeError)
})
