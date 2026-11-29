/** Both the initial read and reconnect require an own data field. Never execute an error accessor. */
export function terminalObservationErrorCode(error: unknown): string | undefined {
  try {
    const descriptor = error !== null && (typeof error === 'object' || typeof error === 'function')
      ? Object.getOwnPropertyDescriptor(error, 'code') : undefined
    const code = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined
    return typeof code === 'string' ? code : undefined
  } catch {
    return undefined
  }
}

/**
 * An Agent Session survives a Runtime restart even when its old CtxMux Run does not.
 * Only the original Runtime's typed missing result authorizes this recovery path.
 * The Session observation IPC carries that code as data; display text cannot replace it.
 */
export function isVanishedAgentRunError(error: unknown): boolean {
  return terminalObservationErrorCode(error) === 'CTXMUX_run_not_found'
}
