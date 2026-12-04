import { RequestHandler } from 'express'
import axios from 'axios'
import { handleError } from '../../utils/requests'
import {
  closeQuietly,
  diagnoseConnectionError,
  getAzureErrorMessage,
  onConnectionError,
} from '../../utils/azure'
import {
  ResultReason,
  SpeechConfig,
  SpeechSynthesisOutputFormat,
  SpeechSynthesisWordBoundaryEventArgs,
  SpeechSynthesizer,
} from 'microsoft-cognitiveservices-speech-sdk'
import { Readable } from 'stream'

/** Longest a synthesis may take before the request fails instead of hanging. */
const SYNTHESIS_TIMEOUT = 45000

class AzureSpeechError extends Error {
  constructor(
    message: string,
    public httpStatus: number,
    public code?: string,
    public status?: number,
  ) {
    super(message)
  }
}

const plugin: Izabela.Server.Plugin = ({ app, config }) => {
  const listVoicesHandler: RequestHandler = async (
    {
      body: {
        credentials: { apiKey, region },
      },
    },
    res,
  ) => {
    try {
      const endpoint = `https://${region}.tts.speech.${
        region.startsWith('china') ? 'azure.cn' : 'microsoft.com'
      }/cognitiveservices/voices/list`
      const { data: voices } = await axios.get(endpoint, {
        headers: {
          'Ocp-Apim-Subscription-Key': apiKey,
        },
      })
      res.status(200).json(voices)
    } catch (e: any) {
      const status = e?.response?.status
      if (!Number.isInteger(status))
        return handleError(res, 'Internal server error', e, 500)
      // Azure answers a rejected key here with an empty body; its token
      // endpoint explains why.
      const message =
        getAzureErrorMessage(e.response.data) ??
        (status === 401 || status === 403
          ? (await diagnoseConnectionError({ apiKey, region })).message
          : undefined) ??
        `Microsoft Azure Speech rejected the request (HTTP ${status}).`
      handleError(res, 'Internal server error', { message, status }, 500)
    }
  }

  const synthesizeSpeechHandler: RequestHandler = async (
    {
      body: {
        credentials: { apiKey, region },
        payload,
        includeTimestamps,
      },
    },
    res,
  ) => {
    try {
      const s = new Readable()

      const timestamps: SpeechSynthesisWordBoundaryEventArgs[] = []
      const speechConfig = SpeechConfig.fromSubscription(apiKey, region)
      speechConfig.speechSynthesisLanguage = payload.voice.Locale
      speechConfig.speechSynthesisVoiceName = payload.voice.ShortName
      speechConfig.speechSynthesisOutputFormat =
        SpeechSynthesisOutputFormat.Audio24Khz160KBitRateMonoMp3

      if (includeTimestamps) speechConfig.requestWordLevelTimestamps()

      const synthesizer = new SpeechSynthesizer(speechConfig)

      if (includeTimestamps) {
        synthesizer.wordBoundary = (_, e) => {
          timestamps.push(e)
        }
      }

      const audioContent: ArrayBuffer = await new Promise((resolve, reject) => {
        let settled = false
        const settle = (complete: () => void) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          detachConnectionError()
          closeQuietly(synthesizer)
          complete()
        }
        const fail = (error: unknown) => settle(() => reject(error))
        // Nothing calls back when the connection fails (SDK 1.53), so the
        // request is bounded and connection errors are diagnosed directly.
        const timer = setTimeout(
          () =>
            fail(
              new AzureSpeechError(
                'Microsoft Azure Speech did not respond in time.',
                504,
                'ETIMEDOUT',
              ),
            ),
          SYNTHESIS_TIMEOUT,
        )
        const detachConnectionError = onConnectionError(synthesizer, () => {
          void diagnoseConnectionError({ apiKey, region })
            .catch(() => ({
              message: 'Could not connect to Microsoft Azure Speech.',
              code: 'ERR_NETWORK',
              status: undefined,
            }))
            .then(({ message, code, status }) =>
              fail(new AzureSpeechError(message, 502, code, status)),
            )
        })
        const onResult = (result: any) => {
          if (result?.reason === ResultReason.Canceled)
            fail(
              new AzureSpeechError(
                result.errorDetails ||
                  'Microsoft Azure Speech canceled the synthesis.',
                502,
              ),
            )
          else settle(() => resolve(result.audioData))
        }
        if (payload.ssml) {
          synthesizer.speakSsmlAsync(payload.ssml, onResult, fail)
        } else {
          synthesizer.speakTextAsync(payload.text, onResult, fail)
        }
      })

      const stream = s.pipe(res)
      stream.on('finish', () => {})
      s.push(Buffer.from(audioContent))
      s.push(null)

      if (timestamps.length) {
        res.setHeader(
          'Data',
          JSON.stringify({
            timestamps,
          }),
        )
      }
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
      })
    } catch (e: any) {
      return handleError(
        res,
        'Internal server error',
        e,
        e instanceof AzureSpeechError ? e.httpStatus : 500,
      )
    }
  }
  app.post('/api/tts/microsoft-azure/list-voices', listVoicesHandler)
  app.post(
    '/api/tts/microsoft-azure/synthesize-speech',
    synthesizeSpeechHandler,
  )
  app.post(
    '/api/tts/microsoft-azure/synthesize-speech/stream',
    synthesizeSpeechHandler,
  )
}

export default plugin
