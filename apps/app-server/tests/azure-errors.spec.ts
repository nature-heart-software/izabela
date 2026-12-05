import { boundary, resetBoundaries } from './boundaries'
import { harness, request } from './http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ResultReason,
  SpeechSynthesizer,
} from 'microsoft-cognitiveservices-speech-sdk'
import ma from '../src/plugins/speech-apis/ma'

const KEY = 'azure-fixture-subscription-key-0042'
const credentials = { apiKey: KEY, region: 'westus' }
const reason =
  'Access denied due to invalid subscription key or wrong API endpoint.'
const synthesize = () =>
  request(
    harness(ma, directory).app,
    '/api/tts/microsoft-azure/synthesize-speech',
    {
      credentials,
      payload: { text: 'hello', voice: { Locale: 'en-US', ShortName: 'x' } },
    },
  )
const listVoices = () =>
  request(harness(ma, directory).app, '/api/tts/microsoft-azure/list-voices', {
    credentials,
  })
const axiosFailure = (status: number, data: unknown = '') =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data },
  })

let directory: string
let listeners: ((event: { name: string }) => void)[]
let detached: number
beforeEach(() => {
  resetBoundaries()
  directory = mkdtempSync(join(tmpdir(), 'app-server-azure-'))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  listeners = []
  detached = 0
  // SDK 1.53 exposes the websocket's events on the synthesizer adapter.
  Object.defineProperty(SpeechSynthesizer.prototype, 'internalData', {
    configurable: true,
    get: () => ({
      connectionEvents: {
        attach(listener: (event: { name: string }) => void) {
          listeners.push(listener)
          return { detach: () => void detached++ }
        },
      },
    }),
  })
  // What 1.53 does on a rejected key, unknown region or refused connection:
  // one generic ConnectionErrorEvent and no callback, ever.
  boundary.azure.mockImplementation(() => {
    setImmediate(() =>
      listeners.forEach((listener) =>
        listener({ name: 'ConnectionErrorEvent' }),
      ),
    )
  })
})
afterEach(() => {
  delete (SpeechSynthesizer.prototype as any).internalData
  rmSync(directory, { recursive: true, force: true })
  vi.useRealTimers()
})

describe('Azure synthesis failures that never call back (SDK 1.53)', () => {
  it('reports a rejected key with the provider reason and status', async () => {
    boundary.post.mockRejectedValue(
      axiosFailure(401, { error: { code: '401', message: reason } }),
    )
    const response = await synthesize()
    expect(response.status).toBe(502)
    expect(response.json()).toEqual({ error: reason, status: 401 })
    expect(boundary.post).toHaveBeenCalledOnce()
    expect(boundary.post.mock.calls[0][0]).toBe(
      'https://westus.api.cognitive.microsoft.com/sts/v1.0/issueToken',
    )
    expect(boundary.azureClose).toHaveBeenCalledOnce()
    expect(detached).toBe(1)
  })
  it.each(['ENOTFOUND', 'ECONNREFUSED'])(
    'reports %s as a connection failure',
    async (code) => {
      boundary.post.mockRejectedValue(
        Object.assign(new Error(`connect ${code} westus`), { code }),
      )
      const response = await synthesize()
      expect(response.status).toBe(502)
      expect(response.json()).toEqual({
        error: `Could not connect to Microsoft Azure Speech in region "westus" (${code}).`,
        code,
      })
      expect(boundary.azureClose).toHaveBeenCalledOnce()
    },
  )
  it('never returns the key when the provider reason echoes it', async () => {
    boundary.post.mockRejectedValue(
      axiosFailure(401, {
        error: {
          message: `Bad key ${KEY} for wss://westus.tts.speech.microsoft.com/?Ocp-Apim-Subscription-Key=${KEY}`,
        },
      }),
    )
    const response = await synthesize()
    expect(response.text).not.toContain(KEY)
    expect(response.json().error).toContain('[REDACTED]')
  })
  it('fails with ETIMEDOUT within the synthesis limit when nothing happens', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    boundary.azure.mockImplementation(() => {})
    const pending = synthesize()
    while (!boundary.azure.mock.calls.length)
      await new Promise((resolve) => setImmediate(resolve))
    vi.advanceTimersByTime(44999)
    await new Promise((resolve) => setImmediate(resolve))
    expect(boundary.azureClose).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    const response = await pending
    expect(response.status).toBe(504)
    expect(response.json()).toEqual({
      error: 'Microsoft Azure Speech did not respond in time.',
      code: 'ETIMEDOUT',
    })
    expect(boundary.azureClose).toHaveBeenCalledOnce()
    expect(boundary.post).not.toHaveBeenCalled()
  })
  it('turns a canceled result into an error instead of empty audio', async () => {
    boundary.azure.mockImplementation((_text, success) =>
      success({
        reason: ResultReason.Canceled,
        errorDetails: `Unable to contact server. wss://westus.tts.speech.microsoft.com/?Ocp-Apim-Subscription-Key=${KEY}`,
      }),
    )
    const response = await synthesize()
    expect(response.status).toBe(502)
    expect(response.text).not.toContain(KEY)
    expect(response.json().error).toMatch(/^Unable to contact server\./)
    expect(boundary.azureClose).toHaveBeenCalledOnce()
  })
})

describe('Azure voice list errors', () => {
  it('replaces the empty 401 body with Azure’s reason', async () => {
    boundary.get.mockRejectedValue(axiosFailure(401))
    boundary.post.mockRejectedValue(
      axiosFailure(401, { error: { code: '401', message: reason } }),
    )
    const response = await listVoices()
    expect(response.status).toBe(500)
    expect(response.json()).toEqual({ error: reason, status: 401 })
  })
  it('forwards the provider message from the response body', async () => {
    boundary.get.mockRejectedValue(
      axiosFailure(400, { error: { message: `Region rejected for ${KEY}` } }),
    )
    const response = await listVoices()
    expect(response.json()).toEqual({
      error: 'Region rejected for [REDACTED]',
      status: 400,
    })
    expect(boundary.post).not.toHaveBeenCalled()
  })
  it('falls back to the provider status when there is no explanation', async () => {
    boundary.get.mockRejectedValue(axiosFailure(429))
    const response = await listVoices()
    expect(response.json()).toEqual({
      error: 'Microsoft Azure Speech rejected the request (HTTP 429).',
      status: 429,
    })
  })
  it('keeps the transport code when Azure cannot be reached', async () => {
    boundary.get.mockRejectedValue(
      Object.assign(new Error('getaddrinfo ENOTFOUND westus.tts'), {
        code: 'ENOTFOUND',
      }),
    )
    const response = await listVoices()
    expect(response.json()).toEqual({
      error: 'getaddrinfo ENOTFOUND westus.tts',
      code: 'ENOTFOUND',
    })
  })
})
