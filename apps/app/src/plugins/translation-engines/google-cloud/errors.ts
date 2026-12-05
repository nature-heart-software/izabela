export const CREDENTIALS_NOT_FOUND_MESSAGE =
  'Google Cloud credentials were not found. Import them in the Google Cloud settings.'
export const CREDENTIALS_FILE_INVALID_MESSAGE =
  'The Google Cloud credentials file is invalid. Import it again in the Google Cloud settings.'
export const CREDENTIALS_REJECTED_MESSAGE =
  'Google Cloud credentials are invalid or expired.'

// OAuth token endpoint errors (RFC 6749) that mean the service account was rejected.
const rejectedCredentialCodes = new Set([
  'invalid_grant',
  'invalid_client',
  'unauthorized_client',
])
// google-auth-library prefixes every failure to load the file at
// GOOGLE_APPLICATION_CREDENTIALS (always set by the app) with this sentence,
// followed by a local path.
const credentialFileFailure =
  /^Unable to read the credential file specified by the GOOGLE_APPLICATION_CREDENTIALS environment variable/
const missingFile = /does not exist, or it is not a file|ENOENT/
const noCredentials = /^Could not load the default credentials/
// Missing fields, broken JSON or an unreadable private key.
const invalidFile =
  /does not contain a (client_email|private_key) field|private_key and client_email are required|Invalid JSON key file|DECODER routines|PEM routines/

/**
 * Google's credential failures in plain words: the auth library reports them
 * as a bare OAuth code ("invalid_grant"), an OpenSSL code or a sentence ending
 * in a local path. Returns `{ message }` for a known credential failure (Google's
 * own description is kept when it explains the rejection) and the original
 * error otherwise, so network failures keep their category.
 */
export function describeGoogleCloudError(error: unknown): unknown {
  const e = error as any
  const data = e?.response?.data
  if (
    typeof data?.error === 'string' &&
    rejectedCredentialCodes.has(data.error)
  ) {
    const detail =
      typeof data.error_description === 'string'
        ? data.error_description.trim().replace(/\.$/, '')
        : ''
    return {
      message: detail
        ? `${CREDENTIALS_REJECTED_MESSAGE.slice(0, -1)} (${detail}).`
        : CREDENTIALS_REJECTED_MESSAGE,
    }
  }
  const message = typeof e?.message === 'string' ? e.message : ''
  if (noCredentials.test(message))
    return { message: CREDENTIALS_NOT_FOUND_MESSAGE }
  if (credentialFileFailure.test(message))
    return {
      message: missingFile.test(message)
        ? CREDENTIALS_NOT_FOUND_MESSAGE
        : CREDENTIALS_FILE_INVALID_MESSAGE,
    }
  if (
    invalidFile.test(message) ||
    (typeof e?.code === 'string' && e.code.startsWith('ERR_OSSL'))
  )
    return { message: CREDENTIALS_FILE_INVALID_MESSAGE }
  return error
}
