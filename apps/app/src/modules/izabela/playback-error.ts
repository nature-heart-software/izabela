// MediaError codes (HTMLMediaElement.error.code).
const MEDIA_ERR_ABORTED = 1
const MEDIA_ERR_NETWORK = 2
const MEDIA_ERR_DECODE = 3
export const MEDIA_ERR_SRC_NOT_SUPPORTED = 4

const messages: Record<number, string> = {
  [MEDIA_ERR_NETWORK]:
    'The audio stopped downloading. Check your connection and try again.',
  [MEDIA_ERR_DECODE]:
    'The audio could not be decoded. The provider may have returned damaged audio.',
  [MEDIA_ERR_SRC_NOT_SUPPORTED]:
    "The provider returned audio that can't be played.",
}
const externalMessages: Record<number, string> = {
  [MEDIA_ERR_SRC_NOT_SUPPORTED]: 'The audio file could not be played.',
}
const codes: Record<number, string> = {
  [MEDIA_ERR_ABORTED]: 'MEDIA_ERR_ABORTED',
  [MEDIA_ERR_NETWORK]: 'MEDIA_ERR_NETWORK',
  [MEDIA_ERR_DECODE]: 'MEDIA_ERR_DECODE',
  [MEDIA_ERR_SRC_NOT_SUPPORTED]: 'MEDIA_ERR_SRC_NOT_SUPPORTED',
}

/**
 * A reportable error for a failed <audio> element, built only from its
 * MediaError code. Chromium's own message (pipeline internals, and "Format
 * error" even for network failures) and the element's source are never copied.
 * Returns undefined when the element carries no MediaError.
 */
export function toPlaybackError(
  mediaError: { code?: number } | null | undefined,
  { external = false }: { external?: boolean } = {},
): Error | undefined {
  const code = mediaError?.code
  if (typeof code !== 'number' || !codes[code]) return undefined
  // Aborted loading is intentional; AbortError is never reported.
  if (code === MEDIA_ERR_ABORTED)
    return Object.assign(new Error('The audio was aborted.'), {
      name: 'AbortError',
      code: codes[code],
    })
  const message = (external && externalMessages[code]) || messages[code]
  return Object.assign(new Error(message), {
    name: 'MediaError',
    code: codes[code],
  })
}
