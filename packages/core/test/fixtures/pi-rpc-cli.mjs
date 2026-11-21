import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const argv = process.argv.slice(2)
const cwd = process.cwd()
const resumeIndex = argv.indexOf('--session')
const transcript = resumeIndex === -1 ? join(cwd, 'Pi case file.jsonl') : argv[resumeIndex + 1]
const originalEntries = resumeIndex === -1 ? [] : readFileSync(transcript, 'utf8').trim().split('\n').map(line => JSON.parse(line))
const sessionId = originalEntries[0]?.id ?? 'fixture-pi-native-session'
const trace = record => appendFileSync(process.env.PI_FIXTURE_TRACE, JSON.stringify({ pid: process.pid, ...record }) + '\n')
const send = record => process.stdout.write(JSON.stringify(record) + '\r\n')
const reply = (request, data) => send({ id: request.id, type: 'response', command: request.type, success: true, data })
trace({ type: 'invocation', argv, cwd, profile: process.env.PI_CODING_AGENT_DIR, credentialLeaked: Boolean(process.env.AGENTMUX_PI_RPC_ACTOR_TOKEN),
  originalInputs: originalEntries.filter(entry => entry.message?.role === 'user').map(entry => entry.message.content) })

if (argv[argv.indexOf('--mode') + 1] !== 'rpc') process.exit(0)
let streaming = false
let number = originalEntries.length
let leaf = originalEntries.length > 1 ? originalEntries.at(-1).id : null
let remaining = 0
let message
let thinkingLevel = 'medium'
const models = [{ provider: 'fixture', id: 'original', name: 'Original model', input: ['text'] },
  { provider: 'fixture', id: 'other', name: 'Other model', input: ['text', 'image'] }]
let model = models[0]
const persist = () => {
  if (!existsSync(transcript)) writeFileSync(transcript, JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd }) + '\n')
  const user = { type: 'message', id: `user-${number}`, parentId: leaf, message: { role: 'user', content: message, timestamp: Date.now() } }
  const assistant = { type: 'message', id: `assistant-${number}`, parentId: user.id,
    message: { role: 'assistant', content: [{ type: 'text', text: 'Pi succeeded' }], stopReason: 'stop', timestamp: Date.now() } }
  appendFileSync(transcript, [user, assistant].map(value => JSON.stringify(value)).join('\n') + '\n')
  leaf = assistant.id
  send({ type: 'message_end', message: assistant.message })
}
const handle = frame => {
  trace(frame)
  if (frame.type === 'get_state') {
    reply(frame, { sessionId, sessionFile: process.env.PI_FIXTURE_MISMATCH && resumeIndex !== -1 ? transcript + '.different' : transcript,
      isStreaming: streaming, isCompacting: false, model, thinkingLevel })
  } else if (frame.type === 'get_available_models') {
    reply(frame, { models })
  } else if (frame.type === 'get_available_thinking_levels') {
    reply(frame, { levels: ['off', 'medium', 'high'] })
  } else if (frame.type === 'set_model') {
    model = models.find(item => item.provider === frame.provider && item.id === frame.modelId)
    reply(frame, model)
  } else if (frame.type === 'set_thinking_level') {
    thinkingLevel = frame.level
    reply(frame)
  } else if (frame.type === 'prompt') {
    message = frame.message
    number++
    if (message === '/handled') { reply(frame, { disposition: 'handled' }); return }
    if (message === '/rejected') {
      send({ id: frame.id, type: 'response', command: frame.type, success: false, error: 'Fixture rejected input' })
      return
    }
    streaming = true
    reply(frame, { disposition: 'started' })
    send({ type: 'agent_start' })
    send({ type: 'agent_end', messages: [], willRetry: true })
    if (message === 'Native forms') {
      remaining = 4
      send({ type: 'extension_ui_request', id: 'native-notice', method: 'notify', message: 'Ordinary notification' })
      send({ type: 'extension_ui_request', id: 'native-select', method: 'select', title: 'Choose one', options: ['Alpha', '岩石\u2028🪨'] })
      send({ type: 'extension_ui_request', id: 'native-confirm', method: 'confirm', title: 'Confirmation', message: 'Proceed now?' })
      send({ type: 'extension_ui_request', id: 'native-input', method: 'input', title: 'Enter a value', placeholder: 'example' })
      send({ type: 'extension_ui_request', id: 'native-editor', method: 'editor', title: 'Review draft', prefill: 'Original\nDraft' })
    } else if (message !== 'Abort me') {
      persist()
      streaming = false
      send({ type: 'agent_settled', aborted: false })
    }
  } else if (frame.type === 'extension_ui_response' && --remaining === 0) {
    persist()
    streaming = false
    send({ type: 'agent_settled', aborted: false })
  } else if (frame.type === 'abort') {
    streaming = false
    send({ type: 'agent_settled', aborted: true })
    reply(frame)
  }
}

process.stdin.setEncoding('utf8')
let source = ''
process.stdin.on('data', chunk => {
  source += chunk
  const records = source.split('\n')
  source = records.pop()
  for (const line of records) handle(JSON.parse(line))
})
