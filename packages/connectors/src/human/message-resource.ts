import { AgentMuxError, CONTEXT_RESOURCE_LIMIT } from '@agentmux/core'

export function resourceUnavailable(): never {
  throw new AgentMuxError('Cannot read this attachment. Check access or open it in the original conversation (8 MiB limit).', 'CONTROL_UNAVAILABLE')
}

/** Stop consuming a chunked or decoded response as soon as it crosses the personal read limit. */
export async function readMessageResource(response: Response): Promise<Uint8Array> {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > CONTEXT_RESOURCE_LIMIT ||
      /^(?:text\/html|application\/json)\b/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel()
    return resourceUnavailable()
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.length
      if (length > CONTEXT_RESOURCE_LIMIT) return resourceUnavailable()
      chunks.push(chunk.value)
    }
    return length ? Buffer.concat(chunks, length) : resourceUnavailable()
  } finally {
    await reader.cancel()
  }
}
