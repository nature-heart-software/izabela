/**
 * Azure Speech SDK 1.53 helpers for the main process.
 *
 * When the websocket cannot be opened (rejected key, unknown region, no
 * network) the SDK raises a generic "ConnectionErrorEvent" and then never
 * cancels or calls back. These helpers notice that event and ask Azure's token
 * endpoint why, so the failure is reported with the provider's reason.
 */

type Closable = { close?: (...args: any[]) => unknown } | null | undefined

/** Close an SDK object without letting its disposal throw or reject. */
export function closeQuietly(target: Closable) {
  try {
    const result = target?.close?.()
    // AudioConfig.close() throws in 1.53 (PushAudioInputStreamImpl.turnOff
    // returns undefined); other closes may return a rejecting promise.
    if (result && typeof (result as Promise<unknown>).then === 'function')
      (result as Promise<unknown>).then(undefined, () => {})
  } catch {
    // Disposal failures carry nothing the user can act on.
  }
}

/**
 * Call `onError` once when the SDK reports that its websocket failed.
 * Returns a detach function; SDK objects without connection events are ignored.
 */
export function onConnectionError(sdkObject: any, onError: () => void) {
  let fired = false
  let listener: { detach?: () => unknown } | undefined
  try {
    listener = sdkObject?.internalData?.connectionEvents?.attach?.(
      (event: { name?: string }) => {
        if (fired || event?.name !== 'ConnectionErrorEvent') return
        fired = true
        onError()
      },
    )
  } catch {
    listener = undefined
  }
  return () => closeQuietly({ close: () => listener?.detach?.() })
}

const regionPattern = /^[a-z0-9-]{1,64}$/i

/**
 * Explain a failed Azure Speech connection: the provider's own reason when the
 * key is rejected (`status`), or a transport `code` when Azure is unreachable.
 * Never includes the subscription key or a URL carrying it.
 */
export async function diagnoseConnectionError(
  { apiKey, region }: { apiKey: string; region: string },
  {
    fetch: fetchImpl = fetch,
    timeout = 10000,
  }: { fetch?: typeof fetch; timeout?: number } = {},
): Promise<{ status?: number; code?: string; message: string }> {
  const validRegion = regionPattern.test(region || '')
  const unreachable = (code: string) => ({
    code,
    message: `Could not connect to Microsoft Azure Speech${
      validRegion ? ` in region "${region}"` : ''
    } (${code}).`,
  })
  // The region becomes a host name; never send the key anywhere else.
  if (!validRegion) return unreachable('ENOTFOUND')
  const domain = region.toLowerCase().startsWith('china')
    ? 'azure.cn'
    : 'microsoft.com'
  let response: Response
  try {
    response = await fetchImpl(
      `https://${region}.api.cognitive.${domain}/sts/v1.0/issueToken`,
      {
        method: 'POST',
        headers: { 'Ocp-Apim-Subscription-Key': apiKey },
        signal: AbortSignal.timeout(timeout),
      },
    )
  } catch (error: any) {
    const code = [error?.cause?.code, error?.code].find(
      (value) => typeof value === 'string' && /^[A-Z0-9_]{2,40}$/.test(value),
    )
    return unreachable(
      code ?? (error?.name === 'TimeoutError' ? 'ETIMEDOUT' : 'ERR_NETWORK'),
    )
  }
  // The key works, so the speech websocket itself could not be reached.
  if (response.ok) return unreachable('ERR_NETWORK')
  let reason: unknown
  try {
    const body = await response.json()
    reason = body?.error?.message ?? body?.message
  } catch {
    reason = undefined
  }
  return {
    status: response.status,
    message:
      typeof reason === 'string' && reason.trim()
        ? reason.trim()
        : `Microsoft Azure Speech rejected the connection (HTTP ${response.status}).`,
  }
}
