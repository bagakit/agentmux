import { AgentMuxError, CONTEXT_RESOURCE_CHUNK_LIMIT, CONTEXT_RESOURCE_LIMIT, type ContextSignal, type ContextSource,
  type UserContextChannel } from '@agentmux/core'

export function resourceUnavailable(): never {
  throw new AgentMuxError('Cannot read this attachment. Check access or open it in the original conversation.', 'CONTROL_UNAVAILABLE')
}

export function previewTooLarge(): never {
  throw new AgentMuxError('Preview exceeds 8 MiB. Use Save to download the full attachment.', 'CONTROL_UNAVAILABLE')
}

/** Both entry points use identical source, identity and resource checks. Only inline reads buffer a whole response. */
export function resourceReaders(open: (source: ContextSource, event: ContextSignal, id: string, current: () => Promise<void>,
  signal: AbortSignal, inline: boolean, staging?: Parameters<NonNullable<UserContextChannel['streamResource']>>[5]) => AsyncGenerator<Uint8Array, void>): Required<Pick<UserContextChannel, 'resource' | 'streamResource'>> {
  return {
    async resource(source, event, id, current, signal = new AbortController().signal) {
      const chunks: Uint8Array[] = []
      let length = 0
      for await (const bytes of open(source, event, id, current, signal, true)) {
        length += bytes.length
        if (length > CONTEXT_RESOURCE_LIMIT) previewTooLarge()
        chunks.push(bytes)
      }
      return length ? Buffer.concat(chunks, length) : resourceUnavailable()
    },
    async *streamResource(source, event, id, current, signal, staging) {
      signal.throwIfAborted()
      const stream = open(source, event, id, current, signal, false, staging)
      // A consumer can disappear between pulls. Close the provider even if the reader never asks for another chunk.
      const stop = () => { void stream.return().catch(() => {}) }
      signal.addEventListener('abort', stop, { once: true })
      try {
        yield* stream
        signal.throwIfAborted()
      } finally {
        signal.removeEventListener('abort', stop)
      }
    }
  }
}

/** Only pass a provider-verified URL. Never follow redirects or expose response bodies and credentials in errors. */
export async function* fetchMessageResource(url: string, token: string, signal: AbortSignal, inline: boolean, size?: number) {
  const stalled = new AbortController()
  const stop = AbortSignal.any([signal, stalled.signal])
  // Time out a stalled provider read, never the whole file or the consumer's wait between pulls.
  async function reading<T>(operation: Promise<T>) {
    const timer = setTimeout(() => stalled.abort(), 30_000)
    try { return await operation } finally { clearTimeout(timer) }
  }
  try {
    signal.throwIfAborted()
    const response = await reading(fetch(url, {
      redirect: 'error', headers: { authorization: 'Bearer ' + token }, signal: stop
    }))
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {})
      throw new AgentMuxError('Check the original account and attachment permissions.', 'CONTROL_PERMISSION_DENIED')
    }
    const encoding = response.headers.get('content-encoding')
    const header = !encoding || encoding === 'identity' ? response.headers.get('content-length') : null
    const expected = header === null ? size : Number(header)
    if (response.status !== 200 || !response.body || response.headers.has('content-range') ||
        /^(?:text\/html|application\/json)\b/i.test(response.headers.get('content-type') ?? '') ||
        expected !== undefined && (!Number.isSafeInteger(expected) || expected < 1 || size !== undefined && expected !== size)) {
      await response.body?.cancel()
      return resourceUnavailable()
    }
    const reader = response.body.getReader()
    const cancel = () => { void reader.cancel().catch(() => {}) }
    stop.addEventListener('abort', cancel, { once: true })
    let length = 0
    try {
      stop.throwIfAborted()
      if (inline && expected !== undefined && expected > CONTEXT_RESOURCE_LIMIT) previewTooLarge()
      for (;;) {
        const chunk = await reading(reader.read())
        stop.throwIfAborted()
        if (chunk.done) break
        length += chunk.value.length
        if (expected !== undefined && length > expected) resourceUnavailable()
        for (let start = 0; start < chunk.value.length; start += CONTEXT_RESOURCE_CHUNK_LIMIT) {
          stop.throwIfAborted()
          yield chunk.value.subarray(start, start + CONTEXT_RESOURCE_CHUNK_LIMIT)
        }
      }
      if (!length || expected !== undefined && length !== expected) resourceUnavailable()
    } finally {
      stop.removeEventListener('abort', cancel)
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof AgentMuxError) throw error
    resourceUnavailable()
  }
}
