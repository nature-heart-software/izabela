import { useSettingsStore } from '@/features/settings/store'
import io from 'socket.io-client'
import engine from './register.node.ts'
import { ENGINE_ID } from './shared.ts'
import { reportProviderError } from '@/features/session-errors/report'

/**
 * engine.io's TransportError ("xhr poll error", "websocket error") says nothing
 * useful; its cause sits in `description` (an ErrorEvent or Error) or, for Node
 * XHR polling, in the request's `statusText`. A transport failure is always a
 * connection failure, whatever the cause. Server-side rejections pass through.
 */
function describeConnectError(error: any) {
  if (error?.type !== 'TransportError') return error
  const code = [
    error.description,
    error.description?.error,
    error.context?.statusText,
  ].find((cause) => typeof cause?.code === 'string')?.code
  return {
    code: 'ERR_NETWORK',
    message: `Could not connect to the local speech recognition server${
      code ? ` (${code})` : ''
    }.`,
  }
}

export default ({ recorder, useRecording }: any) => {
  if (!engine.hasCredentials()) return
  const settingsStore = useSettingsStore()
  const socket = io(
    `ws://localhost:${import.meta.env.VITE_SERVER_WS_PORT || 7071}`,
  )
  let disposed = false
  // socket.io retries every few seconds while the server is down; report each
  // outage once and again only after a successful connection.
  let outage = false
  socket.on('connect', () => {
    outage = false
  })
  socket.on('connect_error', (error) => {
    if (disposed || outage) return
    outage = true
    reportProviderError(
      describeConnectError(error),
      'speech-recognition',
      ENGINE_ID,
    )
  })

  return {
    startStream() {
      const audioChunks: any[] = []

      const recording = useRecording({
        clearOnEnd: true,
        onChunk(chunk: any) {
          audioChunks.push(chunk)
          socket.emit('speech:recording:data:chunk', chunk)
        },
        onEnded() {
          socket.emit('speech:recording:data:end', audioChunks)
        },
      })

      socket.emit('speech:recording:data:start', {
        ...recorder.options,
        language: settingsStore.speechInputLanguage,
        speechRecognitionStrategy: settingsStore.speechRecognitionStrategy,
      })

      recording.startPumping()
    },
    stopStream() {},
    cleanup() {
      disposed = true
      socket.disconnect()
    },
  }
}
