import type { SessionError } from './store'
import { getProviderName } from './provider-name'

const titles = {
  connection: 'Connection error',
  subscription: 'Subscription error',
  other: 'Provider error',
}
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

/** Display text built only from safe metadata; provider messages are never retained. */
export function describeSessionError(
  error: Pick<SessionError, 'category' | 'operation' | 'provider'>,
) {
  const providerName = getProviderName(error)
  return {
    title: titles[error.category],
    source: `${operations[error.operation]}${
      providerName ? ` · ${providerName}` : ''
    }`,
    message: messages[error.category],
  }
}

export function formatSessionErrorTime(createdAt?: string) {
  return createdAt ? new Date(createdAt).toLocaleTimeString() : ''
}

export function formatSessionErrorForClipboard(error: SessionError) {
  const { title, source, message } = describeSessionError(error)
  return [title, source, message, new Date(error.createdAt).toLocaleString()]
    .filter(Boolean)
    .join('\n')
}
