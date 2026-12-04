import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import loadTypescript from '../../../../../../tests/load-typescript.cjs'

test('custom recognition reports connection failures and disconnects silently on cleanup', () => {
  let endpoint,
    closed = 0
  const errors = []
  const socket = new EventEmitter()
  socket.disconnect = () => {
    closed++
  }
  const create = loadTypescript(
    fileURLToPath(new URL('./recognition.node.ts', import.meta.url)),
    {
      '@/features/settings/store': { useSettingsStore: () => ({}) },
      '@/features/session-errors/report': {
        reportProviderError: (...args) => errors.push(args),
      },
      'socket.io-client': (url) => {
        endpoint = url
        return socket
      },
      './register.node.ts': { hasCredentials: () => true },
    },
    { __importMetaEnv: { VITE_SERVER_WS_PORT: '8181' } },
  ).default
  const engine = create({})
  assert.equal(endpoint, 'ws://localhost:8181')
  socket.emit(
    'connect_error',
    Object.assign(Error('controlled disconnect'), { code: 'ECONNRESET' }),
  )
  assert.equal(errors.length, 1)
  assert.equal(errors[0][1], 'speech-recognition')
  assert.equal(
    errors[0][2],
    loadTypescript(fileURLToPath(new URL('./shared.ts', import.meta.url)))
      .ENGINE_ID,
  )
  engine.cleanup()
  socket.emit('connect_error', Error('late after cleanup'))
  assert.equal(errors.length, 1)
  assert.equal(closed, 1)
})

test('custom recognition reports each local server outage once, as a connection failure', () => {
  const errors = []
  const socket = new EventEmitter()
  socket.disconnect = () => {}
  const base = new URL('../../../', import.meta.url)
  const { classifyProviderError, getProviderErrorMessage } = loadTypescript(
    fileURLToPath(new URL('features/session-errors/report.ts', base)),
    { './index': {} },
  )
  const create = loadTypescript(
    fileURLToPath(new URL('./recognition.node.ts', import.meta.url)),
    {
      '@/features/settings/store': { useSettingsStore: () => ({}) },
      '@/features/session-errors/report': {
        reportProviderError: (error) => errors.push(error),
      },
      'socket.io-client': () => socket,
      './register.node.ts': { hasCredentials: () => true },
    },
  ).default
  const engine = create({})
  // engine.io's Node XHR polling: status 0, the socket error on the request.
  const pollError = () =>
    Object.assign(Error('xhr poll error'), {
      type: 'TransportError',
      description: 0,
      context: {
        statusText: Object.assign(Error('connect ECONNREFUSED'), {
          code: 'ECONNREFUSED',
        }),
      },
    })
  for (let attempt = 0; attempt < 5; attempt++)
    socket.emit('connect_error', pollError())
  assert.equal(errors.length, 1, 'reconnect attempts do not report again')
  assert.equal(classifyProviderError(errors[0]), 'connection')
  assert.equal(
    getProviderErrorMessage(errors[0]),
    'Could not connect to the local speech recognition server (ECONNREFUSED).',
  )
  socket.emit('connect')
  socket.emit(
    'connect_error',
    Object.assign(Error('websocket error'), {
      type: 'TransportError',
      description: { message: 'opaque event' },
    }),
  )
  socket.emit('connect_error', pollError())
  assert.equal(errors.length, 2, 'a new outage after reconnecting reports')
  assert.equal(classifyProviderError(errors[1]), 'connection')
  assert.equal(
    getProviderErrorMessage(errors[1]),
    'Could not connect to the local speech recognition server.',
  )
  engine.cleanup()
})
