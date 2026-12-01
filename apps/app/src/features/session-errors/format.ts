import type { SessionError } from './store'
import { getProviderName } from './provider-name'

// The category only picks fallback guidance when the provider gave no message.
const messages = {
  connection: 'Could not connect. Check your connection and try again.',
  subscription:
    'Check your provider subscription, billing or available credits.',
  other:
    'The provider could not complete this operation. Check its settings and try again.',
}
const operations = {
  speech: 'Speech',
  'speech-recognition': 'Speech recognition',
  translation: 'Translation',
  provider: 'Provider',
}

/** Display text built from safe metadata and the sanitized provider message. */
export function describeSessionError(
  error: Pick<SessionError, 'category' | 'operation' | 'provider' | 'message'>,
) {
  const providerName = getProviderName(error)
  return {
    title: `${operations[error.operation]}${
      providerName ? ` · ${providerName}` : ''
    }`,
    // Prefer the provider's own explanation; fall back to generic guidance.
    message: error.message || messages[error.category],
  }
}

export function formatSessionErrorTime(createdAt?: string) {
  return createdAt ? new Date(createdAt).toLocaleTimeString() : ''
}

export function formatSessionErrorForClipboard(error: SessionError) {
  const { title, message } = describeSessionError(error)
  return [title, message, new Date(error.createdAt).toLocaleString()]
    .filter(Boolean)
    .join('\n')
}
