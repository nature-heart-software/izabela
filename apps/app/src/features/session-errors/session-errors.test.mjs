import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const { createPinia, setActivePinia } = createRequire(import.meta.url)('pinia')
import loadTypescript from '../../../../../tests/load-typescript.cjs'
const source = (name) => fileURLToPath(new URL(name, import.meta.url))
const load = (name, mocks = {}, globals = {}) =>
  loadTypescript(source(name), mocks, globals)

function fixture() {
  setActivePinia(createPinia())
  const { useSessionErrorsStore } = load('./store.ts')
  const store = useSessionErrorsStore()
  const mocks = {
    '@/features/session-errors/store': { useSessionErrorsStore: () => store },
  }
  const mainModule = load('./index.ts', mocks)
  const main = mainModule.default
  const report = load('./report.ts', {
    ...mocks,
    './index': { __esModule: true, ...mainModule },
  }).reportProviderError
  return { main, mainModule, report, store }
}

test('classifies structured provider failures without exposing raw data or treating arbitrary forbidden responses as subscriptions', async () => {
  const cases = [
    [{ code: 'ENOTFOUND' }, 'connection'],
    [{ name: 'TypeError', message: 'Failed to fetch' }, 'connection'],
    [{ response: { status: 402 } }, 'subscription'],
    [{ status: 403 }, 'other'],
    [{ status: 401 }, 'other'],
    [{ error: { code: 'insufficient_quota' } }, 'subscription'],
    [{ code: 14 }, 'connection'],
    [{ cause: { code: 'ETIMEDOUT' } }, 'connection'],
    [{ status: 429 }, 'other'],
    [null, 'other'],
    ['arbitrary provider rejection', 'other'],
  ]
  for (const [error, category] of cases) {
    const f = fixture()
    await f.report(error, 'translation', 'custom')
    assert.equal(f.store.entries[0].category, category, JSON.stringify(error))
  }
})

test('intentional cancellation does not create session errors', async () => {
  const f = fixture()
  for (const error of [
    { name: 'AbortError' },
    { code: 'ERR_CANCELED' },
    { name: 'CanceledError' },
  ])
    await f.report(error, 'speech', 'openai')
  assert.equal(f.store.entries.length, 0)
})

test('main retains bounded opaque engine IDs without requiring renderer plugin registrations', async () => {
  const f = fixture()
  for (const id of [
    'future-plugin-v7',
    'acme.voice.v2',
    '@acme/voice-v2',
    'acme:voice:v2',
    '声のプラグイン v2',
    'x'.repeat(128),
  ]) {
    await f.report({ status: 402 }, 'speech', id)
    assert.equal(f.store.entries.at(-1).provider, id)
  }
  for (const id of ['x'.repeat(129), '', null, { secret: 'credential' }]) {
    f.main.report({ category: 'other', operation: 'provider', provider: id })
    assert.equal(f.store.entries.at(-1).provider, undefined)
  }
})

test('renderer reports carry only normalized metadata through the IPC boundary', async () => {
  const f = fixture()
  const sent = []
  const { reportProviderError } = load(
    './report.ts',
    { './index': { __esModule: true, ...f.mainModule } },
    {
      window: {
        ElectronSessionErrors: {
          report(value) {
            sent.push(JSON.parse(JSON.stringify(value)))
            f.main.report(sent.at(-1))
          },
        },
      },
    },
  )
  reportProviderError(
    Object.assign(Error('Quota exceeded for this account.'), {
      status: 402,
      config: {
        headers: { Authorization: 'private credential' },
        data: 'private request body',
      },
    }),
    'speech',
    'openai',
  )
  assert.equal(f.store.entries[0].category, 'subscription')
  assert.equal(sent[0].message, 'Quota exceeded for this account.')
  assert.equal(f.store.entries[0].message, 'Quota exceeded for this account.')
  assert.doesNotMatch(
    JSON.stringify(sent),
    /private|request body|Authorization/,
  )
  reportProviderError({ status: 403 }, 'speech', 'openai-tts')
  assert.equal(f.store.entries[1].category, 'other')
  assert.equal(sent[1].provider, 'openai-tts')
  for (const id of ['x'.repeat(129), '', null, { secret: 'credential' }]) {
    reportProviderError({}, 'speech', id)
    assert.equal(sent.at(-1).provider, undefined)
  }
})

test('registered opaque plugin IDs survive reporting IPC and main history into operation-owned names', () => {
  const f = fixture()
  const managerMocks = {
    '@/modules/engine-manager': load('../../modules/engine-manager/index.ts'),
    '@/features/dictionary/store': {
      useDictionaryStore: () => ({ translateText: (text) => text }),
    },
  }
  const managers = Object.fromEntries(
    ['speech', 'speech-recognition', 'translation'].map((operation) => [
      operation,
      load(`../../modules/${operation}-engine-manager/index.ts`, managerMocks)
        .default,
    ]),
  )
  const { getProviderName } = load(
    './provider-name.ts',
    Object.fromEntries(
      Object.entries(managers).map(([operation, manager]) => [
        `@/modules/${operation}-engine-manager`,
        { __esModule: true, default: manager },
      ]),
    ),
  )
  const sent = []
  const { reportProviderError } = load(
    './report.ts',
    { './index': { __esModule: true, ...f.mainModule } },
    {
      window: {
        ElectronSessionErrors: {
          report(value) {
            const payload = JSON.parse(JSON.stringify(value))
            sent.push(payload)
            f.main.report(payload)
          },
        },
      },
    },
  )
  const error = Object.assign(Error('Provider explanation'), {
    status: 402,
    headers: { Authorization: 'PRIVATE_HEADER' },
    config: { data: 'PRIVATE_REQUEST_BODY' },
  })
  for (const id of [
    'future-plugin-v7',
    'acme.voice.v2',
    '@acme/voice-v2',
    'acme:voice:v2',
    '声のプラグイン v2',
    'x'.repeat(128),
  ]) {
    for (const [operation, manager] of Object.entries(managers)) {
      const engine = { id, name: `Registered ${operation} Plugin` }
      if (operation === 'speech') manager.registerEngine(engine)
      else manager.registerEngine(id, engine)
      assert.equal(getProviderName({ provider: id, operation }), engine.name)
      reportProviderError(error, operation, id)
      assert.equal(sent.at(-1).provider, id)
      const entry = f.main.read().entries.at(-1)
      assert.equal(entry.provider, id)
      assert.equal(entry.category, 'subscription')
      assert.equal(getProviderName(entry), engine.name)
    }
  }
  for (const provider of [
    'unregistered-plugin',
    'https://private.example/token',
    'private credential',
  ]) {
    for (const operation of Object.keys(managers)) {
      reportProviderError(error, operation, provider)
      assert.equal(getProviderName(f.main.read().entries.at(-1)), undefined)
    }
  }
  assert.doesNotMatch(
    JSON.stringify({ sent, state: f.main.read() }),
    /PRIVATE_HEADER|PRIVATE_REQUEST_BODY|Authorization|headers|config/,
  )
})

test('a reported provider failure becomes safe session history and clear empties it', async () => {
  const f = fixture()
  await f.report(
    Object.assign(Error('socket hang up'), {
      code: 'ECONNRESET',
      config: { data: 'private request text', headers: { token: 'secret' } },
    }),
    'speech',
    'openai',
  )
  const state = await f.main.read()
  assert.equal(state.entries.length, 1)
  assert.equal(state.entries[0].category, 'connection')
  assert.equal(state.entries[0].operation, 'speech')
  assert.equal(state.entries[0].message, 'socket hang up')
  assert.doesNotMatch(
    JSON.stringify(state),
    /private|request text|token|secret/,
  )
  await f.main.clear()
  assert.equal(f.store.entries.length, 0)
})

test('remove closes one session error and ignores unknown or invalid ids', async () => {
  const f = fixture()
  // Distinct messages: identical repeats are de-duplicated.
  for (const code of ['ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT'])
    await f.report(Object.assign(Error(`private ${code}`), { code }), 'speech')
  const [first, second, third] = f.main.read().entries
  const revision = f.store.revision
  await f.main.remove(second.id)
  assert.equal(
    JSON.stringify(f.store.entries.map((entry) => entry.id)),
    JSON.stringify([first.id, third.id]),
  )
  assert.equal(f.store.revision, revision + 1)
  await f.main.remove('missing')
  await f.main.remove({ id: first.id })
  assert.equal(f.store.entries.length, 2)
  assert.equal(f.store.revision, revision + 1)
})

test('keeps the provider message from API response bodies and ignores generic transport text', async () => {
  const cases = [
    [
      {
        message: 'Request failed with status code 401',
        response: {
          status: 401,
          data: { error: 'Your API key is invalid or has expired.' },
        },
      },
      'Your API key is invalid or has expired.',
    ],
    [
      { response: { status: 400, data: { error: { message: 'Bad voice' } } } },
      'Bad voice',
    ],
    [
      { response: { status: 422, data: { detail: { message: 'Too long' } } } },
      'Too long',
    ],
    [
      { error: { message: 'You exceeded your current quota.' } },
      'You exceeded your current quota.',
    ],
    [{ message: 'HTTP error! Status: 500' }, undefined],
    [{ message: 'Request failed with status code 500' }, undefined],
    [
      { response: { status: 502, data: '<html>Bad gateway</html>' } },
      undefined,
    ],
    [{ status: 402 }, undefined],
  ]
  for (const [error, message] of cases) {
    const f = fixture()
    await f.report(error, 'speech', 'izabela')
    assert.equal(f.store.entries[0].message, message, JSON.stringify(error))
  }
})

test('classifies network codes carried inside proxied API messages as connection failures', async () => {
  const f = fixture()
  await f.report(
    {
      status: 500,
      response: {
        status: 500,
        data: { error: 'getaddrinfo ENOTFOUND cognito-identity.example.com' },
      },
    },
    'speech',
    'amazon-polly',
  )
  assert.equal(f.store.entries[0].category, 'connection')
  assert.equal(
    f.store.entries[0].message,
    'getaddrinfo ENOTFOUND cognito-identity.example.com',
  )
})

test('redacts credential-looking values and bounds provider messages', async () => {
  const f = fixture()
  await f.report(
    Error(
      'Rejected Bearer abc.def-123 with api_key=hunter2 token: s3cr3t key "sk-proj-abcdefghijk" id ' +
        'A'.repeat(40),
    ),
    'translation',
    'custom',
  )
  const { message } = f.store.entries[0]
  assert.doesNotMatch(message, /abc\.def-123|hunter2|s3cr3t|sk-proj|A{32}/)
  assert.match(message, /Bearer \[REDACTED\]/)
  await f.report(Error('x '.repeat(400)), 'translation', 'custom')
  assert.ok(f.store.entries[1].message.length <= 300)
  f.main.report({ category: 'other', operation: 'speech', message: { raw: 1 } })
  assert.equal(f.store.entries.at(-1).message, undefined)
})

test('redacts AWS validation echoes and Cognito identity pool IDs', async () => {
  const f = fixture()
  await f.report(
    {
      response: {
        status: 500,
        data: {
          error:
            "1 validation error detected: Value 'azeazeazeaze' at 'identityPoolId' failed to satisfy constraint",
        },
      },
    },
    'speech',
    'aptts',
  )
  await f.report(
    Error(
      'IdentityPool us-east-1:12345678-1234-1234-1234-123456789abc not found',
    ),
    'speech',
    'aptts',
  )
  const [validation, pool] = f.store.entries.map((entry) => entry.message)
  assert.equal(
    validation,
    "1 validation error detected: Value '[REDACTED]' at 'identityPoolId' failed to satisfy constraint",
  )
  assert.equal(pool, 'IdentityPool [REDACTED] not found')
})

test('classifies local API server failures from the forwarded code and provider status', async () => {
  const cases = [
    [{ error: 'getaddrinfo EAI_FAIL', code: 'ENOTFOUND' }, 'connection'],
    [{ error: 'Payment required', status: 402 }, 'subscription'],
    [{ error: 'Quota', code: 'insufficient_quota' }, 'subscription'],
    [{ error: 'Unauthorized', status: 401 }, 'other'],
  ]
  for (const [data, category] of cases) {
    const f = fixture()
    await f.report(
      Object.assign(Error('Request failed with status code 500'), {
        status: 500,
        response: { status: 500, data },
      }),
      'speech',
      'aptts',
    )
    assert.equal(f.store.entries[0].category, category, JSON.stringify(data))
    assert.equal(f.store.entries[0].message, data.error)
  }
})

function credentialFixture() {
  const f = fixture()
  const secrets = load('./secrets.ts')
  const secretsMock = { '../../features/session-errors/secrets': secrets }
  const managerMocks = {
    '@/modules/engine-manager': load(
      '../../modules/engine-manager/index.ts',
      secretsMock,
    ),
    '@/features/dictionary/store': {
      useDictionaryStore: () => ({ translateText: (text) => text }),
    },
  }
  const managers = Object.fromEntries(
    ['speech', 'speech-recognition', 'translation'].map((operation) => [
      operation,
      load(`../../modules/${operation}-engine-manager/index.ts`, managerMocks)
        .default,
    ]),
  )
  const register = (operation, id, credentials) => {
    const engine = { id, name: id, getCredentials: () => credentials }
    if (operation === 'speech') managers.speech.registerEngine(engine)
    else managers[operation].registerEngine(id, engine)
  }
  const report = load('./report.ts', {
    './index': { __esModule: true, ...f.mainModule },
    './secrets': secrets,
  }).reportProviderError
  return { ...f, secrets, register, report }
}

test("removes the failing engine's exact credentials from speech, translation and recognition messages while keeping regions", () => {
  const f = credentialFixture()
  const cases = [
    [
      'speech',
      'aptts',
      { identityPoolId: 'pool-xyz-42', region: 'eu-west-3' },
      'Identity pool pool-xyz-42 was not found in eu-west-3',
      'Identity pool [REDACTED] was not found in eu-west-3',
    ],
    [
      'speech',
      'gctts',
      { identityPoolId: 'pool-xyz-43', region: 'eu-west-3' },
      'Rejected identityPoolId "pool-xyz-43" (eu-west-3): not a valid pool',
      'Rejected identityPoolId "[REDACTED]" (eu-west-3): not a valid pool',
    ],
    [
      'translation',
      'microsoft-azure-translation',
      { apiKey: 'tr4nsl8-k3y', region: 'westeurope' },
      'The subscription tr4nsl8-k3y is not valid for westeurope.',
      'The subscription [REDACTED] is not valid for westeurope.',
    ],
    [
      'speech-recognition',
      'microsoft-azure-speech-recognition',
      { apiKey: 'r3c0g-k3y', region: 'eastus', language: 'en-US' },
      'Key r3c0g-k3y cannot be used in eastus for en-US',
      'Key [REDACTED] cannot be used in eastus for en-US',
    ],
  ]
  for (const [operation, id, credentials] of cases)
    f.register(operation, id, credentials)
  for (const [operation, id, , message, expected] of cases) {
    f.report({ status: 401, message }, operation, id)
    assert.equal(f.store.entries.at(-1).message, expected, operation)
  }
})

test('scrubs credentials the caller passes and shared bearer keys, longest first, ignoring short values', () => {
  const f = credentialFixture()
  f.register('translation', 'openai-translation', { apiKey: 'other-engine' })
  const unregister = f.secrets.registerSharedSecrets(() => 'univ-key-1')
  f.report(
    Error(
      'pool-xyz-9 and pool-xyz-9-long, region eu-west-1, id abc, univ-key-1',
    ),
    'translation',
    'amazon-translate-translation',
    {
      identityPoolId: 'pool-xyz-9',
      secret: 'pool-xyz-9-long',
      id: 'abc',
      region: 'eu-west-1',
    },
  )
  assert.equal(
    f.store.entries.at(-1).message,
    '[REDACTED] and [REDACTED], region eu-west-1, id abc, [REDACTED]',
  )
  // Another engine's credentials only apply when the failing engine is unknown.
  f.report(Error('other-engine failed'), 'translation', 'custom-translation')
  assert.equal(f.store.entries.at(-1).message, 'other-engine failed')
  f.report(Error('other-engine failed'), 'provider')
  assert.equal(f.store.entries.at(-1).message, '[REDACTED] failed')
  unregister()
  f.report(Error('univ-key-1 rejected'), 'provider')
  assert.equal(f.store.entries.at(-1).message, 'univ-key-1 rejected')
})

test('credential readers that throw do not prevent reporting', () => {
  const f = credentialFixture()
  f.secrets.registerEngineSecrets('broken', () => {
    throw Error('store not ready')
  })
  f.report(Error('Provider explanation'), 'speech', 'broken')
  assert.equal(f.store.entries.at(-1).message, 'Provider explanation')
})

test('a response body stream that drops mid-download is a connection failure with connection guidance', async () => {
  const f = fixture()
  await f.report(new TypeError('network error'), 'speech', 'openai')
  assert.equal(f.store.entries[0].category, 'connection')
  // The terse browser text is generic; the connection fallback text is shown.
  assert.equal(f.store.entries[0].message, undefined)
})

test('removes local file paths that name the OS user from provider messages', async () => {
  const f = fixture()
  const cases = [
    // google-auth-library when the credentials file in userData is missing.
    [
      String.raw`Unable to read the credential file specified by the GOOGLE_APPLICATION_CREDENTIALS environment variable: The file at C:\Users\Jane Doe\AppData\Roaming\Izabela\google-cloud-credentials.json does not exist, or it is not a file. ENOENT: no such file or directory, lstat 'C:\Users\Jane Doe\AppData\Roaming\Izabela\google-cloud-credentials.json'`,
      "Unable to read the credential file specified by the GOOGLE_APPLICATION_CREDENTIALS environment variable: The file at [REDACTED] does not exist, or it is not a file. ENOENT: no such file or directory, lstat '[REDACTED]'",
    ],
    [
      String.raw`ENOENT: no such file or directory, open 'C:\Users\jdoe\AppData\Roaming\Izabela\key.json'`,
      "ENOENT: no such file or directory, open '[REDACTED]'",
    ],
    [
      String.raw`EPERM: operation not permitted, mkdir "C:\Users\Jane Doe"`,
      'EPERM: operation not permitted, mkdir "[REDACTED]"',
    ],
    // JSON-escaped and forward-slash Windows paths.
    [
      String.raw`{"path":"C:\\Users\\jdoe\\key.json"} and C:/Users/jdoe/key.json.`,
      '{"path":"[REDACTED]"} and [REDACTED].',
    ],
    [
      String.raw`Cannot read \\fileserver\home$\jdoe\key.json or \\?\C:\Users\jdoe\key.json, retry`,
      'Cannot read [REDACTED] or [REDACTED], retry',
    ],
    [
      'Missing /home/jdoe/.config/izabela/key.json and /Users/Jane Doe/Library/Application Support/Izabela/key.json.',
      'Missing [REDACTED] and [REDACTED].',
    ],
    ['Cannot open ~/secrets/key.json now', 'Cannot open [REDACTED] now'],
    [
      'Bad file:///C:/Users/jdoe/key.json and file:///home/jdoe/key.json here',
      'Bad [REDACTED] and [REDACTED] here',
    ],
  ]
  for (const [message] of cases) await f.report(Error(message), 'translation')
  assert.deepEqual(
    Array.from(f.store.entries, (entry) => entry.message),
    cases.map(([, expected]) => expected),
  )
  assert.doesNotMatch(JSON.stringify(f.store.entries), /jdoe|Jane|Users|home/)
})

test('removes IP addresses, including the public IP in the Google Translate 429 page', async () => {
  const f = fixture()
  const cases = [
    [
      'Too Many Requests IP: 203.0.113.42, Time: 2026-12-04T10:11:12Z, Url: https://www.google.com/sorry/index?continue=https://translate.google.com/translate_a/single',
      'Too Many Requests IP: [REDACTED], Time: 2026-12-04T10:11:12Z, Url: https://www.google.com/sorry/index?continue=https://translate.google.com/translate_a/single',
    ],
    [
      'Too Many Requests IP: 2a01:e0a:1f2:3b40:9c1d:2e3f:4a5b:6c7d, Time: now',
      'Too Many Requests IP: [REDACTED], Time: now',
    ],
    [
      'connect ETIMEDOUT 192.168.1.20:443 via http://10.0.0.5:8080/v1 from 2001:db8::7, [2001:db8::1]:443, fe80::1%eth0 and ::ffff:198.51.100.3.',
      'connect ETIMEDOUT [REDACTED]:443 via http://[REDACTED]:8080/v1 from [REDACTED], [REDACTED]:443, [REDACTED]%eth0 and [REDACTED].',
    ],
    // Loopback identifies nobody and tells a local server failure apart.
    [
      'connect ECONNREFUSED 127.0.0.1:7000 or ::1',
      'connect ECONNREFUSED 127.0.0.1:7000 or ::1',
    ],
    // Four in-range numbers are treated as an address; prefixed or longer versions survive.
    [
      'engine 1.2.3.4 failed, v1.2.3.4, 1.2.3.4.5, node 20.11.1, build 120.0.6099.109',
      'engine [REDACTED] failed, v1.2.3.4, 1.2.3.4.5, node 20.11.1, build 120.0.6099.109',
    ],
  ]
  for (const [message] of cases) await f.report(Error(message), 'translation')
  assert.deepEqual(
    Array.from(f.store.entries, (entry) => entry.message),
    cases.map(([, expected]) => expected),
  )
})

test('path and IP redaction keeps host names, doc URLs, ARNs, regions and placeholders', async () => {
  const f = fixture()
  const messages = [
    'getaddrinfo ENOTFOUND api.openai.com',
    'Could not load the default credentials. Browse to https://cloud.google.com/docs/authentication/getting-started for more information.',
    'User: arn:aws:iam::123456789012:user/izabela is not authorized to perform: polly:SynthesizeSpeech on resource: arn:aws:polly:eu-west-1::lexicon/main',
    'The security token included in the request is invalid. (Service: Polly, Status Code: 403, Region: us-east-1)',
    'Request to https://eastus.tts.speech.microsoft.com/cognitiveservices/v1 failed with HTTP/1.1 429 at 10:11:12',
    'See https://example.com/home/docs and https://github.com/Users/guide.md',
    "1 validation error detected: Value '[REDACTED]' at 'identityPoolId' failed to satisfy constraint",
  ]
  for (const message of messages) await f.report(Error(message), 'speech')
  assert.deepEqual(
    Array.from(f.store.entries, (entry) => entry.message),
    messages,
  )
})

test('paths and IP addresses are removed before a renderer report crosses IPC', () => {
  const f = fixture()
  const sent = []
  const { reportProviderError } = load(
    './report.ts',
    { './index': { __esModule: true, ...f.mainModule } },
    {
      window: {
        ElectronSessionErrors: {
          report(value) {
            sent.push(JSON.parse(JSON.stringify(value)))
          },
        },
      },
    },
  )
  reportProviderError(
    {
      response: {
        status: 500,
        data: {
          error: String.raw`ENOENT: no such file or directory, open 'C:\Users\jdoe\key.json' from 198.51.100.7`,
        },
      },
    },
    'translation',
    'google-cloud-translation',
  )
  assert.equal(
    sent[0].message,
    "ENOENT: no such file or directory, open '[REDACTED]' from [REDACTED]",
  )
})

test('an identical error within the repeat window is not added again, while different or later ones are', () => {
  const f = fixture()
  const error = {
    category: 'connection',
    operation: 'speech-recognition',
    provider: 'openai-speech-recognition',
    message: 'Transcription connection timed out',
  }
  f.main.report(error)
  f.main.report({ ...error })
  assert.equal(f.store.entries.length, 1, 'identical repeat is dropped')
  const revision = f.store.revision
  for (const change of [
    { category: 'other' },
    { operation: 'translation' },
    { provider: 'ibm-watson-speech-recognition' },
    { message: 'Another failure' },
  ]) {
    f.main.report({ ...error, ...change })
    for (const [key, value] of Object.entries(change))
      assert.equal(f.store.entries.at(-1)[key], value, key)
  }
  assert.equal(f.store.entries.length, 5, 'every different error is added')
  assert.equal(f.store.revision, revision + 4)
  // Only the most recent entry is compared: the original error after another one shows again.
  f.main.report(error)
  assert.equal(f.store.entries.length, 6)
  f.main.report(error)
  assert.equal(f.store.entries.length, 6)
})

test('the same error is added again once the repeat window has passed', () => {
  const f = fixture()
  const error = { category: 'other', operation: 'speech', provider: 'x' }
  f.main.report(error)
  const last = f.store.entries[0]
  f.store.$patch({
    entries: [
      {
        ...last,
        createdAt: new Date(
          Date.now() - f.mainModule.REPEAT_WINDOW - 1,
        ).toISOString(),
      },
    ],
  })
  f.main.report(error)
  assert.equal(f.store.entries.length, 2)
  f.main.report(error)
  assert.equal(f.store.entries.length, 2, 'the new entry starts a new window')
})

test('a cleared or removed error is not treated as on screen', () => {
  const f = fixture()
  const error = { category: 'other', operation: 'speech', message: 'Failed' }
  f.main.report(error)
  f.main.clear()
  f.main.report(error)
  assert.equal(f.store.entries.length, 1)
  f.main.remove(f.store.entries[0].id)
  f.main.report(error)
  assert.equal(f.store.entries.length, 1)
})

test('ElevenLabs SDK errors show the provider detail instead of the raw response body', async () => {
  // Same shape as @elevenlabs/elevenlabs-js ElevenLabsError (loading the SDK is slow).
  class ElevenLabsError extends Error {
    constructor({ statusCode, body }) {
      super(
        `Status code: ${statusCode}
Body: ${JSON.stringify(body, null, 2)}`,
      )
      this.name = 'ElevenLabsError'
      this.statusCode = statusCode
      this.body = body
    }
  }
  const f = fixture()
  await f.report(
    new ElevenLabsError({
      statusCode: 401,
      body: {
        detail: { status: 'invalid_api_key', message: 'Invalid API key' },
      },
    }),
    'speech-recognition',
    'elevenlabs-speech-recognition',
  )
  assert.equal(f.store.entries[0].message, 'Invalid API key')
  assert.equal(f.store.entries[0].category, 'other')
  // FastAPI-style string details are read the same way.
  await f.report(
    new ElevenLabsError({ statusCode: 400, body: { detail: 'Bad audio' } }),
    'speech-recognition',
    'elevenlabs-speech-recognition',
  )
  assert.equal(f.store.entries[1].message, 'Bad audio')
})

test('transport errors carrying a connection cause are connection failures', async () => {
  const f = fixture()
  // engine.io's TransportError keeps the socket failure in `description`.
  await f.report(
    Object.assign(Error('websocket error'), {
      type: 'TransportError',
      description: Object.assign(Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
      }),
    }),
    'speech-recognition',
    'custom',
  )
  assert.equal(f.store.entries[0].category, 'connection')
})

// What the renderer receives from the local API server (apps/app-server
// handleError) for speech engines: fetchApi throws an Error carrying the JSON
// body as response.data; the voice lists use axios, which adds its own wrapper.
function fromLocalServer(data, transport = 'fetch') {
  return transport === 'fetch'
    ? Object.assign(
        new Error(
          typeof data.error === 'string'
            ? data.error
            : 'HTTP error! Status: 500',
        ),
        { status: 500, response: { status: 500, data } },
      )
    : Object.assign(new Error('Request failed with status code 500'), {
        name: 'AxiosError',
        code: 'ERR_BAD_RESPONSE',
        config: { headers: { Authorization: 'Bearer LEAKCHECK-tts-7f3a9c' } },
        response: { status: 500, data },
      })
}

test('speech: no-network failures forwarded by the local API server are connection failures (ElevenLabs, OpenAI)', async () => {
  for (const transport of ['fetch', 'axios'])
    for (const [provider, data] of [
      ['elevenlabs', { error: 'fetch failed', code: 'ENOTFOUND' }],
      ['openai', { error: 'Connection error.', code: 'ENOTFOUND' }],
      ['openai', { error: 'Connection error.', code: 'ECONNREFUSED' }],
      [
        'elevenlabs',
        { error: 'fetch failed', code: 'UND_ERR_CONNECT_TIMEOUT' },
      ],
    ]) {
      const f = fixture()
      await f.report(fromLocalServer(data, transport), 'speech', provider)
      const [entry] = f.store.entries
      assert.equal(entry.category, 'connection', `${provider} ${transport}`)
      // Wrapper text only: the toast shows the connection fallback instead.
      assert.equal(entry.message, undefined, `${provider} ${transport}`)
    }
})

test('speech: provider reasons forwarded by the local API server are shown, credentials never', async () => {
  const marker = 'LEAKCHECK-tts-7f3a9c'
  for (const [provider, data, message] of [
    [
      'google-cloud',
      {
        error: 'API key not valid. Please pass a valid API key.',
        code: 'ERR_BAD_REQUEST',
        status: 400,
      },
      'API key not valid. Please pass a valid API key.',
    ],
    [
      'elevenlabs',
      { error: 'Invalid API key', status: 401 },
      'Invalid API key',
    ],
    [
      'openai',
      {
        error: `Incorrect API key provided: ${marker}.`,
        code: 'invalid_api_key',
        status: 401,
      },
      'Incorrect API key provided: [REDACTED].',
    ],
    // The server's own reason when the provider gave none.
    ['elevenlabs', { error: 'Internal server error', status: 502 }, undefined],
  ]) {
    for (const transport of ['fetch', 'axios']) {
      const f = fixture()
      await f.report(fromLocalServer(data, transport), 'speech', provider, {
        apiKey: marker,
      })
      const [entry] = f.store.entries
      assert.equal(entry.category, 'other', `${provider} ${transport}`)
      assert.equal(entry.message, message, `${provider} ${transport}`)
      assert.ok(!JSON.stringify(f.store.entries).includes(marker))
    }
  }
})

test('speech: a quota status forwarded by the local API server stays a subscription failure', async () => {
  const f = fixture()
  await f.report(
    fromLocalServer({ error: 'Quota exceeded', status: 402 }),
    'speech',
    'elevenlabs',
  )
  assert.equal(f.store.entries[0].category, 'subscription')
})
