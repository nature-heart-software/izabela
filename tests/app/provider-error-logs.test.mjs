import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import * as vue from 'vue'
import loadTypescript from '../load-typescript.cjs'

// Main-process console output is written to main.log by electron-log: a
// provider message that echoes a credential must never reach it.
const root = new URL('../../apps/app/src/', import.meta.url)
const source = (path) => fileURLToPath(new URL(path, root))
const MARKER = 'FAKE-CREDENTIAL-MARKER-c0ffee'
const flush = () => new Promise((resolve) => setImmediate(resolve))
const { describeErrorForLog } = loadTypescript(
  source('features/session-errors/log.ts'),
)

function capture() {
  const lines = []
  const record = (...args) =>
    lines.push(
      args
        .map((arg) =>
          arg instanceof Error ? String(arg.stack ?? arg) : String(arg),
        )
        .join(' '),
    )
  return {
    lines,
    console: { log() {}, info() {}, warn: record, error: record, debug() {} },
  }
}

function assertSafe(lines, expected) {
  assert.equal(lines.length, 1, `expected one log line, got ${lines.length}`)
  assert.doesNotMatch(lines[0], new RegExp(MARKER))
  assert.equal(lines[0], expected)
}

function providerError(name, fields = {}) {
  return Object.assign(
    new Error(`Rejected credential ${MARKER} at https://${MARKER}.invalid`),
    { name },
    fields,
  )
}

test('describeErrorForLog keeps name, code and status but never the message', () => {
  assert.equal(
    describeErrorForLog(
      providerError('AccessDeniedException', {
        $metadata: { httpStatusCode: 403 },
        config: { headers: { Authorization: `Bearer ${MARKER}` } },
        url: `https://api.invalid/?key=${MARKER}`,
      }),
    ),
    'AccessDeniedException status=403',
  )
  assert.equal(
    describeErrorForLog(
      providerError('Error', { code: 14, details: `token ${MARKER}` }),
    ),
    'Error code=14',
  )
  assert.equal(
    describeErrorForLog({
      type: 'invalid_request_error',
      code: 'invalid_api_key',
      message: `Incorrect API key provided: ${MARKER}`,
    }),
    'type=invalid_request_error code=invalid_api_key',
  )
  assert.equal(
    describeErrorForLog(
      Object.assign(new TypeError(`fetch failed ${MARKER}`), {
        cause: Object.assign(new Error(`connect ${MARKER}`), {
          code: 'ECONNREFUSED',
        }),
      }),
    ),
    'TypeError cause=(Error code=ECONNREFUSED)',
  )
  assert.equal(
    describeErrorForLog({ response: { status: 401, data: MARKER } }),
    'status=401',
  )
  // Free text in an identifier field is dropped, not printed.
  assert.equal(
    describeErrorForLog(
      Object.assign(new RangeError('x'), {
        name: `Bad key ${MARKER}`,
        code: `${MARKER} rejected`,
      }),
    ),
    'RangeError',
  )
  assert.equal(describeErrorForLog(`raw message ${MARKER}`), 'string')
  assert.equal(describeErrorForLog(undefined), 'undefined')
  assert.equal(describeErrorForLog({ message: MARKER }), 'object')
})

const settings = { speechInputLanguage: 'en-US' }
const registerNode = {
  hasCredentials: () => true,
  getCredentials: () => ({
    apiKey: 'fixture',
    region: 'us-east-1',
    identityPoolId: 'fixture-pool',
    url: 'https://fixture.invalid',
  }),
}

test('Amazon Transcribe credential refresh failures log without the identity pool', async () => {
  const log = capture()
  const reported = []
  const failure = providerError('ResourceNotFoundException', {
    $metadata: { httpStatusCode: 400 },
  })
  const create = loadTypescript(
    source(
      'plugins/speech-recognition-engines/amazon-transcribe/recognition.node.ts',
    ),
    {
      '@/features/session-errors/report': {
        reportProviderError: (...args) => reported.push(args),
      },
      '@/features/settings/store': { useSettingsStore: () => settings },
      './register.node.ts': registerNode,
      '@aws-sdk/credential-providers': {
        fromCognitoIdentityPool: () => async () => {
          throw failure
        },
      },
      '@aws-sdk/client-transcribe-streaming': {},
    },
    {
      console: log.console,
      setInterval: () => 0,
      clearInterval() {},
      setTimeout,
      clearTimeout,
    },
  ).default
  const engine = create({ useRecording() {} })
  try {
    await flush()
    assert.equal(reported[0][0], failure)
    assertSafe(
      log.lines,
      'Unable to refresh transcription credentials: ResourceNotFoundException status=400',
    )
  } finally {
    engine.cleanup()
  }
})

test('IBM Watson model catalog failures log without the provider message', async () => {
  const log = capture()
  const reported = []
  const failure = providerError('Error', { code: 401, status: 401 })
  const create = loadTypescript(
    source('plugins/speech-recognition-engines/ibm-watson/recognition.node.ts'),
    {
      '@/features/session-errors/report': {
        reportProviderError: (...args) => reported.push(args),
      },
      '@/features/settings/store': { useSettingsStore: () => settings },
      './register.node.ts': registerNode,
      'ibm-watson/auth': { IamAuthenticator: class {} },
      'ibm-watson/speech-to-text/v1': class {
        async listModels() {
          throw failure
        }
      },
    },
    { console: log.console, setTimeout, clearTimeout },
  ).default
  const engine = create({ useRecording() {} })
  try {
    await flush()
    assert.equal(reported[0][0], failure)
    assertSafe(
      log.lines,
      'Unable to list recognition models: Error code=401 status=401',
    )
  } finally {
    engine.cleanup()
  }
})

test('Google Cloud client close failures log without the provider message', async () => {
  const log = capture()
  const create = loadTypescript(
    source(
      'plugins/speech-recognition-engines/google-cloud/recognition.node.ts',
    ),
    {
      '@/features/session-errors/report': { reportProviderError() {} },
      '@/features/settings/store': { useSettingsStore: () => settings },
      './register.node.ts': registerNode,
      './store.ts': { store: { getProperty: () => false } },
      '@google-cloud/speech': {
        v1p1beta1: {
          SpeechClient: class {
            close() {
              return Promise.reject(providerError('Error', { code: 16 }))
            }
          },
        },
      },
    },
    { console: log.console, setTimeout, clearTimeout },
  ).default
  create({ useRecording() {}, sampleRateHertz: 16000 }).cleanup()
  await flush()
  assertSafe(log.lines, 'Unable to close the speech client: Error code=16')
})

class Socket extends EventEmitter {
  static CONNECTING = 0
  static OPEN = 1
  readyState = 1
  sent = []
  send(value) {
    this.sent.push(JSON.parse(value))
  }
  close() {
    this.readyState = 3
    this.emit('close')
  }
}

function loadManager(log) {
  return loadTypescript(
    source(
      'teams/speech-worker/modules/electron-native-speech-recognition/websocket-session-manager.ts',
    ),
    { ws: { WebSocket: Socket } },
    {
      console: log.console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    },
  )
}

test('WebSocket session failures log without the provider message', async () => {
  const log = capture()
  const reported = []
  const failure = providerError('Error', {
    code: 'ECONNREFUSED',
    statusCode: 401,
  })
  const { WebSocketSessionManager } = loadManager(log)
  const manager = new WebSocketSessionManager({
    onError: (error) => reported.push(error),
    sessionMaxAge: 60000,
    async factory() {
      throw failure
    },
  })
  try {
    assert.equal(await manager.getSession(), null)
    assert.equal(reported[0], failure)
    assertSafe(
      log.lines,
      'Unable to establish transcription session: Error code=ECONNREFUSED status=401',
    )
  } finally {
    manager.stop()
  }
})

test('OpenAI realtime error events log their type and code without the masked key', async () => {
  const log = capture()
  const reported = []
  const sockets = []
  class OpenAISocket extends Socket {
    constructor() {
      super()
      sockets.push(this)
      setImmediate(() => this.emit('open'))
    }
  }
  const globals = {
    console: log.console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  }
  const manager = loadTypescript(
    source(
      'teams/speech-worker/modules/electron-native-speech-recognition/websocket-session-manager.ts',
    ),
    { ws: { WebSocket: OpenAISocket } },
    globals,
  )
  const create = loadTypescript(
    source('plugins/speech-recognition-engines/openai/recognition.node.ts'),
    {
      ws: { WebSocket: OpenAISocket },
      '@/features/session-errors/report': {
        reportProviderError: (...args) => reported.push(args),
      },
      '@/features/settings/store': { useSettingsStore: () => settings },
      '@/teams/speech-worker/modules/electron-native-speech-recognition/websocket-session-manager.ts':
        manager,
      './store.ts': { store: { getProperty: () => '' } },
      './register.node.ts': registerNode,
    },
    globals,
  ).default
  const engine = create({
    useRecording() {
      return { startPumping() {}, stopPumping() {}, resolve() {} }
    },
  })
  try {
    await engine.startStream()
    const error = {
      type: 'invalid_request_error',
      code: 'invalid_api_key',
      message: `Incorrect API key provided: ${MARKER}`,
    }
    sockets[0].emit(
      'message',
      Buffer.from(JSON.stringify({ type: 'error', error })),
    )
    await flush()
    assert.match(reported[0][0].message, new RegExp(MARKER))
    assertSafe(
      log.lines,
      'OpenAI transcription failed: type=invalid_request_error code=invalid_api_key',
    )
  } finally {
    engine.cleanup()
  }
})

test('Native speech recognition start failures log without the provider message', async () => {
  const log = capture()
  const reported = []
  const failure = providerError('CredentialsProviderError', {
    code: 'NotAuthorizedException',
  })
  const scope = vue.effectScope()
  const recorderStream = new PassThrough()
  const recognition = vue.reactive({ recording: false })
  const start = loadTypescript(
    source(
      'teams/speech-worker/modules/electron-native-speech-recognition/index.ts',
    ),
    {
      vue,
      '@/features/session-errors/report': {
        reportProviderError: (...args) => reported.push(args),
      },
      '@/features/settings/store': {
        useSettingsStore: () => ({
          speechRecognitionStrategy: 'continuous',
          soxPreRecordingChunks: 1,
          soxPostRecordingChunks: 1,
          soxDevice: 0,
          selectedSpeechRecognitionEngine: 'fixture',
        }),
      },
      '@/features/speech/store': {
        useSpeechRecognitionStore: () => recognition,
      },
      'node-record-lpcm16': {
        record: () => ({ stream: () => recorderStream, stop() {} }),
      },
      '@/electron/utils.ts': { EXTERNALS_DIR: 'fixture-resources' },
      '@packages/toolbox': {
        Deferred() {
          let resolve
          const promise = new Promise((done) => {
            resolve = done
          })
          return { promise, resolve }
        },
      },
      'electron-postman': { ipcMain: { sendTo() {} } },
      '@/modules/speech-recognition-engine-manager': {
        getEngineById: () => ({
          id: 'fixture',
          recognitionFn: () => ({
            startStream: () => Promise.reject(failure),
            stopStream() {},
            cleanup() {},
          }),
        }),
      },
    },
    { console: log.console },
  ).default
  let cleanup
  try {
    scope.run(() => {
      cleanup = start()
    })
    recognition.recording = true
    await vue.nextTick()
    await flush()
    assert.equal(reported[0][0], failure)
    assertSafe(
      log.lines,
      'Unable to start speech recognition: CredentialsProviderError code=NotAuthorizedException',
    )
  } finally {
    cleanup?.()
    scope.stop()
    recorderStream.destroy()
  }
})
