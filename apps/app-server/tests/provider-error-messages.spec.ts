import { boundary, resetBoundaries } from './boundaries'
import { harness, request } from './http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fetcher } from '@elevenlabs/elevenlabs-js/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import gc from '../src/plugins/speech-apis/gc'
import el from '../src/plugins/speech-apis/el'
import openai from '../src/plugins/speech-apis/openai'

// Fake credentials only; none may reach a response.
const MARKER = 'LEAKCHECK-7f3a9c'
const apiKey = `${MARKER}-apikey-0123456789`
let directory: string
beforeEach(() => {
  resetBoundaries()
  directory = mkdtempSync(join(tmpdir(), 'app-server-'))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.stubEnv('NODE_ENV', 'production')
})
afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
  vi.unstubAllEnvs()
})
const api = (provider: string, action: string) =>
  `/api/tts/${provider}/${action}`
const body = (payload: unknown = {}) => ({
  credentials: { apiKey },
  payload,
})
// undici's "no network" failure: the system code is two causes deep.
const offline = (host: string) =>
  new TypeError('fetch failed', {
    cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), {
      code: 'ENOTFOUND',
      errno: -3008,
      syscall: 'getaddrinfo',
      hostname: host,
    }),
  })
function expectNoCredential(response: { text: string }) {
  expect(response.text).not.toContain(MARKER)
}

describe('Google Cloud forwards Google’s reason instead of axios’s status line', () => {
  // axios 0.27 rejection for a Google API error, as gc.ts receives it.
  const googleError = (status: number, message: string, reason: string) =>
    Object.assign(new Error(`Request failed with status code ${status}`), {
      name: 'AxiosError',
      code: 'ERR_BAD_REQUEST',
      config: {
        url: `https://texttospeech.googleapis.com/v1beta1/voices?key=${apiKey}`,
      },
      request: { path: `/v1beta1/voices?key=${apiKey}` },
      response: {
        status,
        statusText: 'Bad Request',
        headers: { 'content-type': 'application/json; charset=UTF-8' },
        config: { url: `?key=${apiKey}` },
        data: {
          error: {
            code: status,
            message,
            status: 'INVALID_ARGUMENT',
            details: [
              {
                '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
                reason,
                domain: 'googleapis.com',
                metadata: { service: 'texttospeech.googleapis.com' },
              },
            ],
          },
        },
      },
    })
  it.each([
    ['list-voices', 'get'],
    ['synthesize-speech', 'post'],
    ['synthesize-speech/stream', 'post'],
  ] as const)('%s', async (action, method) => {
    boundary[method].mockRejectedValue(
      googleError(
        400,
        'API key not valid. Please pass a valid API key.',
        'API_KEY_INVALID',
      ),
    )
    const response = await request(
      harness(gc, directory).app,
      api('google-cloud', action),
      body({ input: { text: 'hello' }, audioConfig: {} }),
    )
    expect(response.status).toBe(500)
    expect(response.json()).toEqual({
      error: 'API key not valid. Please pass a valid API key.',
      code: 'ERR_BAD_REQUEST',
      status: 400,
    })
    expectNoCredential(response)
  })
  it('still removes a credential Google echoes in its message', async () => {
    boundary.get.mockRejectedValue(
      googleError(400, `Invalid key ${apiKey} for project.`, 'API_KEY_INVALID'),
    )
    const response = await request(
      harness(gc, directory).app,
      api('google-cloud', 'list-voices'),
      body(),
    )
    expect(response.json().error).toBe('Invalid key [REDACTED] for project.')
    expectNoCredential(response)
  })
  it('keeps the network code when Google is unreachable', async () => {
    boundary.post.mockRejectedValue(
      Object.assign(
        new Error('getaddrinfo ENOTFOUND texttospeech.googleapis.com'),
        { code: 'ENOTFOUND', config: { url: `?key=${apiKey}` } },
      ),
    )
    const response = await request(
      harness(gc, directory).app,
      api('google-cloud', 'synthesize-speech'),
      body({ audioConfig: {} }),
    )
    expect(response.json()).toEqual({
      error: 'getaddrinfo ENOTFOUND texttospeech.googleapis.com',
      code: 'ENOTFOUND',
    })
  })
})

describe('ElevenLabs forwards its reason and network code (installed SDK fetcher)', () => {
  // The installed SDK's own fetcher, over a fake transport.
  const viaFetcher = (fetchFn: () => Promise<Response>) =>
    boundary.fetch.mockImplementation((args: any) =>
      fetcher({ ...args, fetchFn, maxRetries: 0 }),
    )
  const unauthorized = () =>
    new Response(
      JSON.stringify({
        detail: {
          type: 'authentication_error',
          code: 'invalid_api_key',
          message: 'Invalid API key',
          status: 'invalid_api_key',
          request_id: '6f0c1d2e3b4a5968778695a4b3c2d1e0',
        },
      }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    )
  it.each([
    'list-voices',
    'list-models',
    'synthesize-speech',
    'synthesize-speech/stream',
  ])(
    '%s: invalid key shows the provider sentence, not the JSON body',
    async (action) => {
      viaFetcher(async () => unauthorized())
      const response = await request(
        harness(el, directory).app,
        api('elevenlabs', action),
        body({ text: 'hello', voice: { voiceId: 'voice' } }),
      )
      expect(response.status).toBe(500)
      expect(response.json()).toEqual({ error: 'Invalid API key', status: 401 })
      expectNoCredential(response)
    },
  )
  it('validation errors (FastAPI detail list) show the first message', async () => {
    viaFetcher(
      async () =>
        new Response(
          JSON.stringify({
            detail: [
              {
                loc: ['body', 'model_id'],
                msg: 'Model not found',
                type: 'value_error',
              },
            ],
          }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
    )
    const response = await request(
      harness(el, directory).app,
      api('elevenlabs', 'synthesize-speech'),
      body({ text: 'hello', voice: { voiceId: 'voice' } }),
    )
    expect(response.json()).toEqual({ error: 'Model not found', status: 422 })
  })
  it('an HTML error page is not forwarded', async () => {
    viaFetcher(
      async () =>
        new Response(`<html><body>Bad gateway ${apiKey}</body></html>`, {
          status: 502,
          headers: { 'content-type': 'text/html' },
        }),
    )
    const response = await request(
      harness(el, directory).app,
      api('elevenlabs', 'list-voices'),
      body(),
    )
    expect(response.json()).toEqual({
      error: 'Internal server error',
      status: 502,
    })
    expectNoCredential(response)
  })
  it('no network forwards the nested system code', async () => {
    viaFetcher(async () => {
      throw offline('api.elevenlabs.io')
    })
    const response = await request(
      harness(el, directory).app,
      api('elevenlabs', 'list-voices'),
      body(),
    )
    expect(response.json()).toEqual({
      error: 'fetch failed',
      code: 'ENOTFOUND',
    })
  })
})

describe('OpenAI forwards its reason and network code (installed SDK)', () => {
  it('no network forwards the nested system code', async () => {
    boundary.fetch.mockRejectedValue(offline('api.openai.com'))
    const response = await request(
      harness(openai, directory).app,
      api('openai', 'synthesize-speech'),
      body({ input: 'hello', voice: 'alloy' }),
    )
    expect(response.status).toBe(500)
    expect(response.json()).toEqual({
      error: 'Connection error.',
      code: 'ENOTFOUND',
    })
  })
  it('an API error shows the provider sentence without the status prefix', async () => {
    boundary.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            message: `Incorrect API key provided: ${apiKey}.`,
            type: 'invalid_request_error',
            param: null,
            code: 'invalid_api_key',
          },
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    )
    const response = await request(
      harness(openai, directory).app,
      api('openai', 'synthesize-speech'),
      body({ input: 'hello', voice: 'alloy' }),
    )
    expect(response.json()).toEqual({
      error: 'Incorrect API key provided: [REDACTED].',
      code: 'invalid_api_key',
      status: 401,
    })
    expectNoCredential(response)
  })
})
