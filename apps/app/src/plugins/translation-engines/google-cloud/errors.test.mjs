import assert from 'node:assert/strict'
import test from 'node:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import loadTypescript from '../../../../../../tests/load-typescript.cjs'

const require = createRequire(import.meta.url)
const { createPinia, setActivePinia } = require('pinia')
// The auth library and gaxios the installed @google-cloud/translate uses.
const translateRequire = createRequire(
  require.resolve('@google-cloud/translate'),
)
const { GoogleAuth } = translateRequire('google-auth-library')
const { GaxiosError } = createRequire(
  translateRequire.resolve('google-auth-library'),
)('gaxios')

const source = (name) => fileURLToPath(new URL(name, import.meta.url))
const sessionErrors = (name) =>
  fileURLToPath(
    new URL(`../../../features/session-errors/${name}`, import.meta.url),
  )
const MARKER = 'LEAKCHECK-gcp-7f3a9c'
const errors = loadTypescript(source('./errors.ts'))

function fixture() {
  setActivePinia(createPinia())
  const { useSessionErrorsStore } = loadTypescript(sessionErrors('store.ts'))
  const store = useSessionErrorsStore()
  const mocks = {
    '@/features/session-errors/store': { useSessionErrorsStore: () => store },
  }
  const main = loadTypescript(sessionErrors('index.ts'), mocks)
  const report = loadTypescript(sessionErrors('report.ts'), {
    ...mocks,
    './index': { __esModule: true, ...main },
  })
  return { report, store }
}

/** Report `error` the way the main-process translation bridge does. */
function reportTranslation(error) {
  const f = fixture()
  f.report.reportProviderError(
    errors.describeGoogleCloudError(error),
    'translation',
    'google-cloud-translation',
  )
  const serialized = JSON.stringify(f.store.entries)
  assert.ok(!serialized.includes(MARKER), `credential leaked: ${serialized}`)
  assert.equal(f.store.entries.length, 1)
  return f.store.entries[0]
}

// The real google-auth-library failures, reproduced offline: no request is sent.
async function withCredentialsFile(contents, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${MARKER}-`))
  const previous = process.env.GOOGLE_APPLICATION_CREDENTIALS
  const file = path.join(dir, 'google-cloud-speech-credentials.json')
  if (contents !== undefined) fs.writeFileSync(file, contents)
  process.env.GOOGLE_APPLICATION_CREDENTIALS = file
  const fetch = globalThis.fetch
  globalThis.fetch = () => {
    throw new Error('Unexpected network request')
  }
  try {
    return await run()
  } finally {
    globalThis.fetch = fetch
    if (previous === undefined)
      delete process.env.GOOGLE_APPLICATION_CREDENTIALS
    else process.env.GOOGLE_APPLICATION_CREDENTIALS = previous
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
const capture = (promise) =>
  promise.then(
    () => assert.fail('expected a failure'),
    (error) => error,
  )
const loadClient = () =>
  new GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  }).getClient()
const serviceAccount = (privateKey) =>
  JSON.stringify({
    type: 'service_account',
    project_id: `${MARKER}-project`,
    private_key_id: `${MARKER}-key-id`,
    client_email: `${MARKER}@fixture.iam.gserviceaccount.com`,
    private_key: privateKey,
  })

test('Google Cloud translation: a missing credentials file says to import credentials, never the local path', async () => {
  const error = await withCredentialsFile(undefined, () =>
    capture(loadClient()),
  )
  assert.match(error.message, /Unable to read the credential file/)
  assert.ok(error.message.includes(MARKER), 'fixture should echo the path')
  const { category, operation, provider, message } = reportTranslation(error)
  assert.deepEqual(
    { category, operation, provider, message },
    {
      category: 'other',
      operation: 'translation',
      provider: 'google-cloud-translation',
      message: errors.CREDENTIALS_NOT_FOUND_MESSAGE,
    },
  )
})

test('Google Cloud translation: an unreadable or incomplete credentials file is reported as invalid', async () => {
  for (const contents of [
    '{not json',
    JSON.stringify({ type: 'service_account' }),
  ]) {
    const error = await withCredentialsFile(contents, () =>
      capture(loadClient()),
    )
    const entry = reportTranslation(error)
    assert.equal(entry.category, 'other')
    assert.equal(entry.message, errors.CREDENTIALS_FILE_INVALID_MESSAGE)
  }
})

test('Google Cloud translation: a malformed private key is reported as an invalid file, not an OpenSSL code', async () => {
  const error = await withCredentialsFile(
    serviceAccount(
      `-----BEGIN PRIVATE KEY-----\n${MARKER}\n-----END PRIVATE KEY-----\n`,
    ),
    async () => capture((await loadClient()).getAccessToken()),
  )
  assert.equal(error.code, 'ERR_OSSL_UNSUPPORTED')
  const entry = reportTranslation(error)
  assert.equal(entry.category, 'other')
  assert.equal(entry.message, errors.CREDENTIALS_FILE_INVALID_MESSAGE)
})

test('Google Cloud translation: a rejected service account (invalid_grant) says so and keeps Google’s description', async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
  const error = await withCredentialsFile(
    serviceAccount(privateKey),
    async () => {
      const client = await loadClient()
      // Google's token endpoint answer for an unknown service account.
      client.transporter = {
        request: async (options) => {
          throw new GaxiosError(
            'Request failed with status code 400',
            options,
            {
              status: 400,
              statusText: 'Bad Request',
              headers: new Headers(),
              config: options,
              data: {
                error: 'invalid_grant',
                error_description: 'Invalid grant: account not found',
              },
            },
          )
        },
      }
      return capture(client.getAccessToken())
    },
  )
  // The signed assertion (with the fake client email) is in the raw error only.
  assert.match(String(error.config.data), /assertion=/)
  assert.equal(error.message, 'invalid_grant: Invalid grant: account not found')
  const entry = reportTranslation(error)
  assert.equal(entry.category, 'other')
  assert.equal(
    entry.message,
    'Google Cloud credentials are invalid or expired (Invalid grant: account not found).',
  )
  assert.equal(
    reportTranslation({ response: { data: { error: 'invalid_client' } } })
      .message,
    errors.CREDENTIALS_REJECTED_MESSAGE,
  )
})

test('Google Cloud translation: no credentials at all says to import them', () => {
  const entry = reportTranslation(
    new Error(
      'Could not load the default credentials. Browse to https://cloud.google.com/docs/authentication/getting-started for more information.',
    ),
  )
  assert.equal(entry.message, errors.CREDENTIALS_NOT_FOUND_MESSAGE)
})

test('Google Cloud translation: network and API failures are left as they are', () => {
  const offline = Object.assign(
    new Error(
      'request to https://oauth2.googleapis.com/token failed, reason: connect ECONNREFUSED 127.0.0.1:443',
    ),
    { code: 'ECONNREFUSED' },
  )
  assert.equal(errors.describeGoogleCloudError(offline), offline)
  assert.equal(reportTranslation(offline).category, 'connection')
  const denied = Object.assign(new Error('Permission denied on the service.'), {
    code: 403,
    response: {
      status: 403,
      data: {
        error: { code: 403, message: 'Permission denied on the service.' },
      },
    },
  })
  assert.equal(errors.describeGoogleCloudError(denied), denied)
  assert.equal(
    reportTranslation(denied).message,
    'Permission denied on the service.',
  )
})

test('Google Cloud translation bridge reports the clear message (installed client, missing file)', async () => {
  const f = fixture()
  const { ElectronTranslation } = loadTypescript(
    fileURLToPath(
      new URL(
        '../../../modules/electron-translation/index.ts',
        import.meta.url,
      ),
    ),
    { '@/features/session-errors/report': f.report },
  )
  const result = await withCredentialsFile(undefined, () =>
    ElectronTranslation().translate('Hello', { to: 'fr' }),
  )
  assert.equal(result, 'Hello')
  assert.equal(f.store.entries.length, 1)
  assert.equal(f.store.entries[0].category, 'other')
  assert.equal(f.store.entries[0].provider, 'google-cloud-translation')
  assert.equal(f.store.entries[0].message, errors.CREDENTIALS_NOT_FOUND_MESSAGE)
  assert.ok(!JSON.stringify(f.store.entries).includes(MARKER))
})
