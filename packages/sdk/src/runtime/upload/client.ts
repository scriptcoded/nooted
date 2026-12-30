// One upload request. Returns what the caller should do next; never throws.
import { classify } from './classify.ts'
import type { UploadOutcome, UploadResult } from './classify.ts'
import { log } from '../safe.ts'
import { getState } from '../state.ts'

const REQUEST_TIMEOUT_MS = 60_000

export async function upload(bytes: Uint8Array, token: string, nootedUrl: string, cancel?: AbortSignal): Promise<UploadOutcome> {
  let result: UploadResult
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS)
  const onCancel = () => abort.abort()
  if (cancel?.aborted) onCancel()
  cancel?.addEventListener('abort', onCancel)
  try {
    // No `keepalive`: it caps the body at 64 KB and reports are usually larger.
    const response = await fetch(`${nootedUrl}/api/sdk/reports`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
        authorization: `Bearer ${token}`,
      },
      body: bytes as unknown as BodyInit,
      signal: abort.signal,
    })
    // A preview token ends with 401 or 403 (wrong origin, replaced): both mean "open the preview again".
    result = { status: getState().previewMode && response.status === 403 ? 401 : response.status }
    // Drain so the connection can be reused; the body is not needed.
    void response.arrayBuffer().catch(() => undefined)
  } catch {
    result = { networkError: true }
  } finally {
    clearTimeout(timer)
    cancel?.removeEventListener('abort', onCancel)
  }
  const outcome = classify(result)
  if (outcome === 'permanent' && 'status' in result) {
    log.warn(`the server rejected the report (HTTP ${result.status}); it will not be retried`)
  }
  return outcome
}
