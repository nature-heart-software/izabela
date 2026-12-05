import {
  useSessionErrorsStore,
  type SessionError,
} from '@/features/session-errors/store'

// Main need not load renderer plugins. Bound opaque IDs without restricting the registry's alphabet.
export function normalizeProviderId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
    ? value
    : undefined
}

// The renderer sanitizes messages; main only accepts bounded strings across IPC.
export function normalizeErrorMessage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const message = value.trim()
  return message ? message.slice(0, 300) : undefined
}

/** Identical errors reported again within this window are already on screen. */
export const REPEAT_WINDOW = 60 * 1000

// Engine start and the next turn, or a retry loop, often report the same failure.
// Only the most recent entry is compared, so any different error is still added and
// a repeat after the window (measured from the entry on screen) shows again.
function isRepeat(previous: SessionError | undefined, entry: SessionError) {
  return (
    !!previous &&
    previous.category === entry.category &&
    previous.operation === entry.operation &&
    previous.provider === entry.provider &&
    previous.message === entry.message &&
    // Absolute: a clock set backwards must not hide errors for longer than the window.
    Math.abs(Date.parse(entry.createdAt) - Date.parse(previous.createdAt)) <
      REPEAT_WINDOW
  )
}

export default {
  report(
    input: Pick<
      SessionError,
      'category' | 'operation' | 'provider' | 'message'
    >,
  ) {
    const store = useSessionErrorsStore()
    const revision = store.revision + 1
    const entry: SessionError = {
      id: String(revision),
      createdAt: new Date().toISOString(),
      category:
        input?.category === 'connection'
          ? 'connection'
          : input?.category === 'subscription'
            ? 'subscription'
            : 'other',
      operation: ['speech', 'speech-recognition', 'translation'].includes(
        input?.operation,
      )
        ? input.operation
        : 'provider',
      provider: normalizeProviderId(input?.provider),
      message: normalizeErrorMessage(input?.message),
    }
    if (isRepeat(store.entries.at(-1), entry)) return
    store.$patch({
      entries: [...store.entries, entry],
      revision,
    })
  },
  read() {
    const store = useSessionErrorsStore()
    return {
      entries: store.entries.map((entry) => ({ ...entry })),
      revision: store.revision,
    }
  },
  clear() {
    const store = useSessionErrorsStore()
    store.$patch({ entries: [], revision: store.revision + 1 })
  },
  remove(id: string) {
    const store = useSessionErrorsStore()
    if (typeof id !== 'string') return
    const entries = store.entries.filter((entry) => entry.id !== id)
    if (entries.length === store.entries.length) return
    store.$patch({ entries, revision: store.revision + 1 })
  },
}
