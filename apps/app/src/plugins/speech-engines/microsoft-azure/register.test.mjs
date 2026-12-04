import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import loadTypescript from '../../../../../../tests/load-typescript.cjs'

const source = (path) => fileURLToPath(new URL(path, import.meta.url))

function azureEngine(fetchApi) {
  const timers = []
  const engine = loadTypescript(
    source('./register.ts'),
    {
      '@/services': { api() {}, fetchApi },
      '@/modules/speech-engine-manager': { registerEngine: (value) => value },
      '@/features/speech/store': { useSpeechStore: () => ({}) },
      vue: { defineAsyncComponent: () => ({}) },
      './store': { getProperty: () => false, store: {} },
    },
    {
      AbortController,
      setTimeout: (callback, delay) => {
        const timer = { callback, delay, cleared: false }
        timers.push(timer)
        return timer
      },
      clearTimeout: (timer) => {
        if (timer) timer.cleared = true
      },
    },
  ).engine
  return {
    timers,
    synthesize: () =>
      engine.synthesizeSpeech({
        credentials: { apiKey: 'fixture', region: 'westus' },
        payload: { text: 'hello', voice: {} },
      }),
  }
}

// fetch() never settles until its signal aborts, like a request whose
// server never answers.
const hangingFetch = (_type, _endpoint, { signal }) =>
  new Promise((_, reject) =>
    signal.addEventListener('abort', () =>
      reject(new DOMException('The operation was aborted.', 'AbortError')),
    ),
  )

test('Azure synthesis requests time out as a reportable connection failure', async () => {
  const { classifyProviderError } = loadTypescript(
    source('../../../features/session-errors/report.ts'),
    { './index': {} },
  )
  const f = azureEngine(hangingFetch)
  const pending = f.synthesize()
  assert.equal(f.timers.length, 1)
  assert.equal(f.timers[0].delay, 60000)
  f.timers[0].callback()
  const error = await pending.then(
    () => assert.fail('must reject'),
    (value) => value,
  )
  assert.equal(error.code, 'ETIMEDOUT')
  assert.equal(error.message, 'Microsoft Azure Speech did not respond in time.')
  assert.equal(classifyProviderError(error), 'connection')
  assert.equal(f.timers[0].cleared, true)
})

test('Azure synthesis keeps other failures and clears its timer on success', async () => {
  const failure = Object.assign(new Error('Server said no'), { status: 401 })
  const failing = azureEngine(async () => {
    throw failure
  })
  await assert.rejects(failing.synthesize(), (error) => error === failure)
  assert.equal(failing.timers[0].cleared, true)

  const response = { ok: true }
  const working = azureEngine(async () => response)
  assert.equal(await working.synthesize(), response)
  assert.equal(working.timers[0].cleared, true)
})
