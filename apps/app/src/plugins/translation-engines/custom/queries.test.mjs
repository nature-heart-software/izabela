import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import test from 'node:test'
import * as vue from 'vue'
import loadTypescript from '../../../../../../tests/load-typescript.cjs'

const LANGUAGES_SETTLE_DELAY = 1000

test('custom language catalog sends the API key and scopes cached data to endpoint and credentials', async () => {
  const state = vue.reactive({
    endpoint: 'https://fixture.invalid/',
    apiKey: 'encrypted-key',
  })
  const requests = []
  let query
  loadTypescript(fileURLToPath(new URL('./queries.ts', import.meta.url)), {
    vue,
    '@/features/session-errors/query': loadTypescript(
      fileURLToPath(
        new URL('../../../features/session-errors/query.ts', import.meta.url),
      ),
    ),
    'vue-query': {
      useQuery: (options) => {
        query = { key: options.queryKey, fn: options.queryFn, options }
        return query
      },
    },
    axios: {
      post: async (...args) => {
        requests.push(args)
        return {
          data: {
            from: [{ id: 'en', name: 'English' }],
            to: [
              { id: 'fr', name: 'French' },
              { id: 'legacy', value: 'de', name: 'German' },
            ],
          },
        }
      },
    },
    './store': {
      store: {
        getProperty: (name, decrypt) =>
          name === 'apiKey' && decrypt ? 'actual-key' : state[name],
      },
    },
    './shared.ts': { ENGINE_ID: 'custom-translation' },
  }).useGetLanguagesQuery()
  const firstKey = [...query.key.value]
  const catalog = await query.fn()
  assert.equal(catalog.from[0].value, 'en')
  assert.equal(catalog.to[0].value, 'fr')
  assert.equal(catalog.to[1].value, 'de')
  assert.equal(requests[0][0], 'https://fixture.invalid/languages')
  assert.equal(requests[0][1].credentials.apiKey, 'actual-key')
  assert.ok(
    !query.key.value.includes('actual-key'),
    'Plaintext credentials leaked into the cache key',
  )
  state.endpoint = 'https://other.invalid'
  state.apiKey = 'encrypted-replacement'
  // The key follows the settings once they settle (see the typing test below).
  await new Promise((resolve) =>
    setTimeout(resolve, LANGUAGES_SETTLE_DELAY + 50),
  )
  assert.notDeepEqual([...query.key.value], firstKey)
  state.endpoint = ''
  await new Promise((resolve) =>
    setTimeout(resolve, LANGUAGES_SETTLE_DELAY + 50),
  )
  assert.equal(query.options.enabled.value, false)
})

const MARKER = 'LEAKCHECK-custom-7f3a9c'
const sessionErrorsFile = (name) =>
  fileURLToPath(
    new URL(`../../../features/session-errors/${name}`, import.meta.url),
  )

/** The real session-errors store and reporter (main-process path, no IPC). */
function sessionErrors() {
  const { createPinia, setActivePinia } = createRequire(import.meta.url)(
    'pinia',
  )
  setActivePinia(createPinia())
  const { useSessionErrorsStore } = loadTypescript(
    sessionErrorsFile('store.ts'),
  )
  const store = useSessionErrorsStore()
  const mocks = {
    '@/features/session-errors/store': { useSessionErrorsStore: () => store },
  }
  const main = loadTypescript(sessionErrorsFile('index.ts'), mocks)
  const report = loadTypescript(sessionErrorsFile('report.ts'), {
    ...mocks,
    './index': { __esModule: true, ...main },
  })
  return { report, store }
}

/** Timers the test advances by hand. */
function manualTimers() {
  let now = 0
  let nextId = 1
  const pending = new Map()
  return {
    setTimeout: (fn, delay = 0) => {
      const id = nextId++
      pending.set(id, { fn, at: now + delay })
      return id
    },
    clearTimeout: (id) => pending.delete(id),
    advance(ms) {
      now += ms
      for (const [id, timer] of [...pending].sort((a, b) => a[1].at - b[1].at))
        if (timer.at <= now) {
          pending.delete(id)
          timer.fn()
        }
    },
  }
}

function loadQueries(state, post, globals = {}) {
  let query
  const queries = loadTypescript(
    fileURLToPath(new URL('./queries.ts', import.meta.url)),
    {
      vue,
      '@/features/session-errors/query': loadTypescript(
        sessionErrorsFile('query.ts'),
      ),
      'vue-query': {
        useQuery: (options) => {
          query = { key: options.queryKey, fn: options.queryFn, options }
          return query
        },
      },
      axios: { post },
      './store': {
        store: {
          getProperty: (name, decrypt) =>
            name === 'apiKey' && decrypt
              ? `plain:${state.apiKey}`
              : state[name],
        },
      },
      './shared.ts': { ENGINE_ID: 'custom-translation' },
    },
    globals,
  )
  queries.useGetLanguagesQuery()
  return { queries, query }
}

test('custom language list waits for the endpoint and key to settle instead of following every keystroke', () => {
  const timers = manualTimers()
  const state = vue.reactive({ endpoint: '', apiKey: '' })
  const { queries, query } = loadQueries(state, async () => ({}), timers)
  assert.equal(queries.LANGUAGES_SETTLE_DELAY, LANGUAGES_SETTLE_DELAY)
  const keys = new Set([JSON.stringify(query.key.value)])
  // The settings input writes the store on every keystroke.
  const endpoint = 'http://localhost:5000'
  for (let i = 1; i <= endpoint.length; i++) {
    state.endpoint = endpoint.slice(0, i)
    timers.advance(100)
    keys.add(JSON.stringify(query.key.value))
    // Nothing is requested (or reported) for a half-typed value.
    assert.equal(query.options.enabled.value, false)
  }
  for (const char of 'secret') {
    state.apiKey += char
    timers.advance(100)
    keys.add(JSON.stringify(query.key.value))
  }
  assert.equal(keys.size, 1, 'the query key changed while typing')
  timers.advance(LANGUAGES_SETTLE_DELAY)
  assert.deepEqual(
    [...query.key.value],
    ['custom-translation', 'get-languages', endpoint, 'secret'],
  )
  assert.equal(query.options.enabled.value, true)
})

test('custom language list only runs for an http(s) endpoint', () => {
  for (const [endpoint, enabled] of [
    ['', false],
    ['localhost:5000', false],
    ['ftp://fixture.invalid', false],
    ['http://', false],
    ['https://fixture.invalid', true],
  ]) {
    const { query } = loadQueries({ endpoint, apiKey: '' }, async () => ({}))
    assert.equal(query.options.enabled.value, enabled, endpoint)
  }
})

test('custom language list reports a malformed response as an invalid list, not a JavaScript error', async () => {
  for (const data of [
    { languages: ['en'] },
    { from: [{ id: 'en', name: 'English' }] },
    { from: [{ name: 'English' }], to: [] },
    { from: [null], to: [] },
    `<html>${MARKER}</html>`,
    '',
  ]) {
    const { query } = loadQueries(
      { endpoint: 'https://fixture.invalid', apiKey: MARKER },
      async () => ({ data }),
    )
    const error = await query.fn().then(
      () => assert.fail('expected a failure'),
      (e) => e,
    )
    const { report, store } = sessionErrors()
    report.reportProviderError(error, 'translation', 'custom-translation')
    assert.equal(store.entries[0].category, 'other', JSON.stringify(data))
    assert.equal(
      store.entries[0].message,
      'The custom translation server returned an invalid language list.',
    )
    assert.ok(!JSON.stringify(store.entries).includes(MARKER))
  }
})

function loadRegister({ endpoint, apiKey = MARKER, post }) {
  const { report, store } = sessionErrors()
  let engine
  const requests = []
  loadTypescript(fileURLToPath(new URL('./register.ts', import.meta.url)), {
    vue,
    axios: {
      post: async (...args) => {
        requests.push(args)
        return post(...args)
      },
    },
    '@/modules/translation-engine-manager': {
      __esModule: true,
      default: {
        registerEngine: (_id, value) => {
          engine = value
        },
      },
    },
    '@/features/session-errors/report': report,
    './shared.ts': { ENGINE_ID: 'custom-translation', ENGINE_NAME: 'Custom' },
    './store.ts': {
      store: {
        getProperty: (name) =>
          ({ apiKey, endpoint, translateFrom: null, translateTo: 'fr' }[name]),
      },
    },
  })
  return { engine, store, requests }
}

test('custom translation reports a missing or malformed endpoint as a clear configuration message', async () => {
  for (const [endpoint, message] of [
    [undefined, 'The custom translation endpoint is not set.'],
    ['', 'The custom translation endpoint is not set.'],
    [
      `${MARKER}.invalid/translate`,
      'The custom translation endpoint is not a valid http(s) URL.',
    ],
  ]) {
    const { engine, store, requests } = loadRegister({
      endpoint,
      post: async () => ({ data: 'Bonjour' }),
    })
    assert.equal(await engine.translate('Hello', 'fr-FR'), 'Hello')
    assert.equal(requests.length, 0)
    assert.equal(store.entries.length, 1)
    assert.equal(store.entries[0].category, 'other')
    assert.equal(store.entries[0].operation, 'translation')
    assert.equal(store.entries[0].message, message)
    assert.ok(!JSON.stringify(store.entries).includes(MARKER))
  }
})

test('custom translation still posts to the endpoint and reports provider failures', async () => {
  const ok = loadRegister({
    endpoint: 'https://fixture.invalid/',
    post: async () => ({ data: 'Bonjour' }),
  })
  assert.equal(await ok.engine.translate('Hello', 'fr-FR'), 'Bonjour')
  assert.equal(ok.requests[0][0], 'https://fixture.invalid/translate')
  assert.equal(ok.store.entries.length, 0)
  const refused = loadRegister({
    endpoint: 'http://127.0.0.1:1',
    post: async () => {
      throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), {
        code: 'ECONNREFUSED',
      })
    },
  })
  assert.equal(await refused.engine.translate('Hello'), 'Hello')
  assert.equal(refused.store.entries[0].category, 'connection')
})
