import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'

const prompt = 'Respond to the isolated desktop input-response fixture.'

// The loopback endpoint supplies deterministic tokens. The real Codex and its
// provider still own the Agent session, event delivery and transcript.
export async function startChatFixture(executable, home) {
  let request, released
  const release = new Promise(resolve => { released = resolve })
  const observed = { requests: 0, deltasWritten: 0, completed: false, failure: null }
  const deltaWrites = []
  const server = createServer(async (incoming, response) => {
    try {
      let body = ''
      for await (const chunk of incoming) body += chunk
      if (!body.includes(prompt) || request) { response.end('{"data":[]}'); return }
      request = response
      observed.requests++
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.flushHeaders()
      await release
      if (response.destroyed) return
      const event = (value, written) => response.write('event: ' + value.type + '\ndata: ' + JSON.stringify(value) + '\n\n', written)
      const id = 'probe-response', itemId = 'probe-assistant'
      const message = { type: 'message', id: itemId, role: 'assistant' }
      event({ type: 'response.created', response: { id, status: 'in_progress', output: [] } })
      event({ type: 'response.output_item.added', output_index: 0, item: { ...message, status: 'in_progress', content: [] } })
      event({ type: 'response.content_part.added', output_index: 0, item_id: itemId, content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] } })
      let text = ''
      for (let index = 0; index < 100 && !response.destroyed; index++) {
        const delta = 'Background conversation record ' + index + '.\n'
        text += delta
        const startedAtMs = performance.now()
        event({ type: 'response.output_text.delta', output_index: 0, item_id: itemId, content_index: 0, delta }, error => {
          if (error) return
          deltaWrites.push({ startedAtMs, flushedAtMs: performance.now() })
          observed.deltasWritten++
        })
        await new Promise(resolve => setTimeout(resolve, 30))
      }
      if (response.destroyed) return
      const item = { ...message, status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
      event({ type: 'response.output_text.done', output_index: 0, item_id: itemId, content_index: 0, text })
      event({ type: 'response.output_item.done', output_index: 0, item })
      event({ type: 'response.completed', response: { id, status: 'completed', output: [item],
        usage: { input_tokens: 1, output_tokens: 100, total_tokens: 101 } } })
      response.end()
      observed.completed = true
    } catch (error) {
      observed.failure = error.message
      response.destroy()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    prompt, observed,
    executor: { label: 'Private streamed chat', providerId: 'codex', command: executable,
      args: ['--no-alt-screen', '-s', 'read-only', '-a', 'never', '-c', 'model_provider="probe"',
        '-c', 'model="probe"', '-c', 'model_providers.probe.name="Private chat probe"',
        '-c', 'model_providers.probe.base_url="http://127.0.0.1:' + server.address().port + '/v1"',
        '-c', 'model_providers.probe.wire_api="responses"', '-c', 'model_providers.probe.requires_openai_auth=false',
        '-c', 'model_providers.probe.supports_websockets=false', '-c', 'features.plugins=false',
        '-c', 'features.memories=false', '-c', 'features.chronicle=false',
        // The private stream probe needs a live TUI and cannot approve hooks at startup.
        '-c', 'features.hooks=false'],
      env: { CODEX_HOME: home }, injectAgentMuxGuide: false },
    release() { assert.ok(request && !request.destroyed); released() },
    readDeltas() { return deltaWrites.slice() },
    async close() { released(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) },
  }
}
