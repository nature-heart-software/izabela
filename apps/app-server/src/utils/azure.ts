import axios from 'axios'

/**
 * Azure Speech helpers. With SDK 1.53 a rejected key, unknown region or
 * missing network only raises a generic "ConnectionErrorEvent": synthesis then
 * never calls back. These helpers notice that event and ask Azure's token
 * endpoint for the real reason. Messages never contain the subscription key.
 */

export type AzureFailure = { status?: number; code?: string; message: string }

/** Close an SDK object without letting its disposal throw or reject. */
export function closeQuietly(
  target: { close?: (...args: any[]) => unknown } | null | undefined,
) {
  try {
    const result = target?.close?.()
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

/** The provider's explanation from an Azure error body, if it has one. */
export function getAzureErrorMessage(data: unknown): string | undefined {
  const body = data as any
  const message = [
    body?.error?.message,
    body?.message,
    body?.error,
    typeof body === 'string' && !/^\s*</.test(body) ? body : undefined,
  ].find((value) => typeof value === 'string' && value.trim())
  return message?.trim()
}

/**
 * Explain a failed Azure Speech call: the provider's own reason when the key
 * is rejected (`status`), or a transport `code` when Azure is unreachable.
 */
export async function diagnoseConnectionError(
  { apiKey, region }: { apiKey: string; region: string },
  timeout = 10000,
): Promise<AzureFailure> {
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
  try {
    await axios.post(
      `https://${region}.api.cognitive.${domain}/sts/v1.0/issueToken`,
      '',
      { headers: { 'Ocp-Apim-Subscription-Key': apiKey }, timeout },
    )
  } catch (error: any) {
    const status = error?.response?.status
    if (Number.isInteger(status))
      return {
        status,
        message:
          getAzureErrorMessage(error.response.data) ??
          `Microsoft Azure Speech rejected the request (HTTP ${status}).`,
      }
    const code =
      typeof error?.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(error.code)
        ? error.code
        : 'ERR_NETWORK'
    // axios reports its own timeout as ECONNABORTED.
    return unreachable(code === 'ECONNABORTED' ? 'ETIMEDOUT' : code)
  }
  // The key works, so the speech websocket itself could not be reached.
  return unreachable('ERR_NETWORK')
}
