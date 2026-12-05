export const ENGINE_ID = 'customtts' as const
export const ENGINE_NAME = 'Custom' as const
export const LIST_VOICES_QUERY_KEY = 'customtts-list-voices' as const
export const getVoiceName = (voice: any) => voice?.name || 'None'
export const getVoiceId = (voice: any) => voice.name
export const getVoiceCategory = (voice: any) => voice.category || 'General'
export const preferredDefaultVoiceId = null

/**
 * Requests use `responseType: 'blob'`, so an HTTP error body arrives as a Blob
 * and the server's `{ error }` message would be unreadable. Decode it (JSON
 * when possible, text otherwise) in place, keeping the original status.
 */
export async function decodeBlobErrorBody<T>(error: T): Promise<T> {
  const response = (error as any)?.response
  const data = response?.data
  if (!data || typeof data !== 'object' || typeof data.text !== 'function')
    return error
  try {
    const text: string = await data.text()
    try {
      response.data = JSON.parse(text)
    } catch {
      response.data = text
    }
  } catch {
    // Keep the undecodable body; the status still classifies the failure.
  }
  return error
}
