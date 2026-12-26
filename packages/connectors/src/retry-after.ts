/** Only trust a representable HTTP Retry-After delta in whole seconds. */
export function retryAfter(header: string | null) {
  const seconds = header && /^\d+$/u.test(header) ? Number(header) : NaN
  const at = Date.now() + seconds * 1000
  const retrySeconds = Number.isSafeInteger(at) ? seconds : undefined
  return { retrySeconds, retryAt: retrySeconds && at <= 8_640_000_000_000_000 ? at : undefined }
}
