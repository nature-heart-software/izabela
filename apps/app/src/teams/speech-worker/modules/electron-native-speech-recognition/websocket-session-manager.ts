import { WebSocket } from 'ws'
import { describeErrorForLog } from '../../../../features/session-errors/log'

interface WebSocketSession {
  socket: WebSocket
  createdAt: number
  closing: boolean
}

export class WebSocketSessionManager {
  private primary: WebSocketSession | null = null
  private secondary: WebSocketSession | null = null
  private pending = new Map<string, Promise<WebSocketSession | null>>()
  private cancelPending = new Set<() => void>()
  private stopped = false
  // A background refresh only reports the first failure of an outage.
  private failing = false
  private timers: ReturnType<typeof setInterval>[] = []
  private readonly factory: () => Promise<WebSocket>
  private readonly sessionMaxAge: number
  private readonly connectionTimeout: number
  private readonly onError?: (error: unknown) => void
  public readonly ready: Promise<WebSocketSession | null>

  constructor({
    factory,
    sessionMaxAge = 30 * 60 * 1000,
    connectionTimeout = 15000,
    onError,
  }: {
    factory: () => Promise<WebSocket>
    sessionMaxAge?: number
    connectionTimeout?: number
    onError?: (error: unknown) => void
  }) {
    this.factory = factory
    this.sessionMaxAge = sessionMaxAge
    this.connectionTimeout = connectionTimeout
    this.onError = onError
    this.ready = this.refresh('primary')
    this.timers.push(
      setInterval(() => {
        void this.refresh('primary', true)
      }, sessionMaxAge),
    )
    const stagger = setTimeout(() => {
      if (this.stopped) return
      void this.refresh('secondary', true)
      this.timers.push(
        setInterval(() => {
          void this.refresh('secondary', true)
        }, sessionMaxAge),
      )
    }, sessionMaxAge / 2)
    this.timers.push(stagger)
  }

  getStaleAfter() {
    return this.sessionMaxAge * (2 / 3)
  }

  getActiveSession(): WebSocketSession | null {
    if (this.stopped) return null
    return (
      [this.primary, this.secondary].find(
        (session) =>
          session &&
          session.socket.readyState === WebSocket.OPEN &&
          Date.now() - session.createdAt <= this.getStaleAfter(),
      ) || null
    )
  }

  async getSession(): Promise<WebSocketSession | null> {
    if (this.stopped) return null
    return this.getActiveSession() || this.refresh('primary')
  }

  /**
   * `background` refreshes run on idle timers: while the same outage persists they
   * stay silent instead of reporting on every interval. Engine start and turns that
   * need a session always report.
   */
  private refresh(
    slot: 'primary' | 'secondary',
    background = false,
  ): Promise<WebSocketSession | null> {
    if (this.stopped) return Promise.resolve(null)
    const existing = this.pending.get(slot)
    if (existing) return existing
    const request = this.createWebSocketSession()
      .then((session) => {
        if (this.stopped) {
          session.closing = true
          session.socket.close()
          return null
        }
        this.failing = false
        const previous = this[slot]
        this[slot] = session
        if (previous) {
          // Mark ownership before close: its handshake can emit error/1006.
          previous.closing = true
          previous.socket.close()
        }
        return session
      })
      .catch((error) => {
        if (!this.stopped && !(background && this.failing))
          this.onError?.(error)
        if (!this.stopped) this.failing = true
        if (!this.stopped)
          console.error(
            'Unable to establish transcription session:',
            describeErrorForLog(error),
          )
        return null
      })
      .finally(() => {
        this.pending.delete(slot)
      })
    this.pending.set(slot, request)
    return request
  }

  private createWebSocketSession(): Promise<WebSocketSession> {
    return new Promise((resolve, reject) => {
      let socket: WebSocket | undefined
      let settled = false
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        this.cancelPending.delete(cancel)
        socket?.off('open', onOpen)
        socket?.off('close', onClose)
        socket?.off('error', onError)
        if (error) {
          socket?.close()
          reject(error)
        } else
          resolve({ socket: socket!, createdAt: Date.now(), closing: false })
      }
      const onOpen = () => finish()
      const onClose = () =>
        finish(new Error('Transcription connection closed before opening'))
      const onError = (error: Error) => finish(error)
      const cancel = () => finish(new Error('Transcription session stopped'))
      const timeout = setTimeout(
        () =>
          finish(
            // A connection timeout, so it is reported with connection guidance.
            Object.assign(new Error('Transcription connection timed out'), {
              code: 'ETIMEDOUT',
            }),
          ),
        this.connectionTimeout,
      )
      this.cancelPending.add(cancel)
      Promise.resolve()
        .then(() => {
          if (settled || this.stopped)
            throw new Error('Transcription session stopped')
          return this.factory()
        })
        .then((created) => {
          socket = created
          // ws emits an error when a CONNECTING socket is closed during teardown.
          socket.on('error', () => {})
          if (settled || this.stopped) {
            socket.close()
            return
          }
          socket.on('open', onOpen)
          socket.on('close', onClose)
          socket.on('error', onError)
          if (socket.readyState === WebSocket.OPEN) finish()
          else if (socket.readyState !== WebSocket.CONNECTING) onClose()
        })
        .catch(onError)
    })
  }

  public stop() {
    if (this.stopped) return
    this.stopped = true
    this.timers.forEach((timer) => clearTimeout(timer))
    this.timers = []
    this.cancelPending.forEach((cancel) => cancel())
    for (const session of [this.primary, this.secondary]) {
      if (!session) continue
      session.closing = true
      session.socket.close()
    }
    this.primary = this.secondary = null
  }
}
