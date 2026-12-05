/**
 * The provider neither returned a result nor reported a failure after the input
 * ended. Connections that fail report their own error and end the turn first, and a
 * healthy provider answers silence with an empty final result, so this is not a
 * connection problem; it is still reported because the user's speech was lost.
 */
export class NoTranscriptionError extends Error {
  name = 'NoTranscriptionError'
  constructor() {
    super('No transcription was received.')
  }
}

/** Owns a recognition turn until a result, failure, timeout, or engine teardown. */
export function createRecognitionLifecycle(
  resultTimeout = 60000,
  onError?: (error: unknown) => void,
) {
  const active = new Set<() => void>()
  let stopped = false
  return {
    get stopped() {
      return stopped
    },
    create({
      useRecording,
      onChunk,
      onEnded,
      cleanup,
    }: {
      useRecording: (options: any) => any
      onChunk: (chunk: any) => void
      onEnded?: () => any
      cleanup?: (reason: string) => void
    }) {
      let ended = false
      let complete!: () => void
      const done = new Promise<void>((resolve) => {
        complete = resolve
      })
      let inputEnded = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const recording = useRecording({
        onChunk(chunk: any) {
          if (ended) return
          try {
            onChunk(chunk)
          } catch (error) {
            fail(error)
          }
        },
        onEnded() {
          if (ended || inputEnded) return
          inputEnded = true
          timer = setTimeout(
            () => fail(new NoTranscriptionError(), 'timeout'),
            resultTimeout,
          )
          try {
            Promise.resolve(onEnded?.()).catch((error) => fail(error))
          } catch (error) {
            fail(error)
          }
        },
      })
      const cancel = () => finish('', 'cleanup')
      function fail(error: unknown, reason = 'error') {
        if (ended) return
        finish('', reason)
        onError?.(error)
      }
      function finish(text = '', reason = 'complete') {
        if (ended) return
        ended = true
        if (timer !== undefined) clearTimeout(timer)
        active.delete(cancel)
        recording.resolve(typeof text === 'string' ? text : '')
        recording.stopPumping()
        try {
          cleanup?.(reason)
        } catch {
          // A failing SDK disposal must not hide the turn's error or abort
          // engine teardown; the turn has already ended either way.
        } finally {
          complete()
        }
      }
      active.add(cancel)
      return {
        finish,
        fail,
        done,
        get ended() {
          return ended
        },
        start() {
          if (stopped) cancel()
          else recording.startPumping()
        },
      }
    },
    stop() {
      if (stopped) return
      stopped = true
      active.forEach((cancel) => cancel())
      active.clear()
    },
  }
}
