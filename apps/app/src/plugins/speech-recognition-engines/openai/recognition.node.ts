import { createRecognitionLifecycle } from '../../../modules/speech-recognition-engine-manager/lifecycle'
import { Buffer } from 'buffer'
import { WebSocket } from 'ws'
import { useSettingsStore } from '@/features/settings/store'
import { WebSocketSessionManager } from '@/teams/speech-worker/modules/electron-native-speech-recognition/websocket-session-manager.ts'
import { store } from './store.ts'
import engine from './register.node.ts'
import { ENGINE_ID, getTranscriptionOptions } from './shared.ts'
import { reportProviderError } from '@/features/session-errors/report'
import { describeErrorForLog } from '../../../features/session-errors/log'

export default ({ useRecording }: any) => {
  if (!engine.hasCredentials()) return
  const { apiKey } = engine.getCredentials()
  const settingsStore = useSettingsStore()
  const lifecycle = createRecognitionLifecycle(60000, (error) =>
    reportProviderError(error, 'speech-recognition', ENGINE_ID),
  )
  let pendingTurn = Promise.resolve()
  const manager = new WebSocketSessionManager({
    onError: (error) =>
      reportProviderError(error, 'speech-recognition', ENGINE_ID),
    sessionMaxAge: 30 * 60 * 1000,
    async factory() {
      const ws = new WebSocket(
        'wss://api.openai.com/v1/realtime?intent=transcription',
        {
          headers: { Authorization: 'Bearer ' + apiKey },
        },
      )
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'session.update',
            session: {
              type: 'transcription',
              audio: {
                input: {
                  format: { type: 'audio/pcm', rate: 24000 },
                  transcription: getTranscriptionOptions(
                    store.getProperty('model'),
                    store.getProperty('prompt'),
                    settingsStore.speechInputLanguage.split('-')[0],
                  ),
                  turn_detection: null,
                  noise_reduction: { type: 'near_field' },
                },
              },
            },
          }),
        )
      })
      return ws
    },
  })

  return {
    async startStream() {
      if (lifecycle.stopped) return
      let ws: WebSocket | undefined
      let session: Awaited<ReturnType<typeof manager.getSession>> = null
      let ended = false
      let inputEnded = false
      let buffered: Buffer[] = []
      let audioBytes = 0
      const sendChunk = (chunk: Buffer) => {
        if (ws?.readyState === WebSocket.OPEN)
          ws.send(
            JSON.stringify({
              type: 'input_audio_buffer.append',
              audio: chunk.toString('base64'),
            }),
          )
      }
      const commit = () => {
        if (ended) return
        // A tap released before any audio arrived has nothing to transcribe.
        if (!audioBytes) turn.finish()
        else if (ws?.readyState === WebSocket.OPEN)
          ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
      }
      // Capture immediately, including a short turn released while connecting.
      const turn = lifecycle.create({
        useRecording,
        onChunk(chunk: any) {
          if (ended) return
          audioBytes += chunk?.length || chunk?.byteLength || 0
          if (!ws) buffered.push(Buffer.from(chunk))
          else sendChunk(Buffer.from(chunk))
        },
        onEnded() {
          if (inputEnded) return
          inputEnded = true
          commit()
        },
        cleanup(reason) {
          ended = true
          buffered = []
          ws?.off('close', onClose)
          ws?.off('error', onError)
          ws?.off('message', onMessage)
          if (reason === 'timeout' || reason === 'cleanup') ws?.close()
          else if (ws?.readyState === WebSocket.OPEN)
            ws.send(JSON.stringify({ type: 'input_audio_buffer.clear' }))
        },
      })
      const previousTurn = pendingTurn
      pendingTurn = previousTurn.then(() => turn.done)
      function onMessage(message: any) {
        try {
          const msg = JSON.parse(message.toString())
          if (
            msg.type === 'conversation.item.input_audio_transcription.completed'
          )
            turn.finish(msg.transcript || '')
          // A tap shorter than OpenAI's minimum (100 ms) is not a failure.
          if (
            msg.type === 'error' &&
            msg.error?.code === 'input_audio_buffer_commit_empty'
          )
            turn.finish()
          else if (msg.type === 'error') {
            console.error(
              'OpenAI transcription failed:',
              describeErrorForLog(msg.error),
            )
            turn.fail(msg.error)
          }
        } catch (error) {
          turn.fail(error)
        }
      }
      function onError(error: unknown) {
        // Transport errors belong to the active turn, not successful completion.
        if (session?.closing) turn.finish()
        else turn.fail({ code: 'ERR_NETWORK', cause: error })
      }
      function onClose(code: number) {
        // Manager-owned teardown stays silent even if its close handshake fails.
        if (
          !session?.closing &&
          code !== undefined &&
          code !== 1000 &&
          code !== 1005
        )
          turn.fail({ code: 'ERR_NETWORK' })
        else turn.finish()
      }
      turn.start()
      // Each session has one input buffer. Buffer subsequent turns locally until
      // the previous final result has been consumed and its input cleared.
      await previousTurn
      if (turn.ended) return
      session = await manager.getSession()
      ws = session?.socket
      if (turn.ended) return
      if (!ws) {
        turn.finish()
        return
      }
      ws.on('close', onClose)
      ws.on('error', onError)
      ws.on('message', onMessage)
      buffered.forEach(sendChunk)
      buffered = []
      if (inputEnded) commit()
    },
    stopStream() {},
    cleanup() {
      lifecycle.stop()
      manager.stop()
    },
  }
}
