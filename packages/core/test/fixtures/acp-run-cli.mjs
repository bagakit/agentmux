#!/usr/bin/env node
import { appendFileSync, closeSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { setTimeout } from 'node:timers/promises'

const expectedArgs = JSON.parse(process.env.ACP_RUN_EXPECTED_ARGS ?? '["acp"]')
const invocation = JSON.stringify(process.argv.slice(2))
if (process.env.ACP_RUN_INVOCATION) appendFileSync(process.env.ACP_RUN_INVOCATION, invocation + '\n')
if (invocation !== JSON.stringify(expectedArgs) || !process.env.ACP_RUN_TRACE || !process.env.ACP_RUN_RELEASE) process.exit(2)
if (process.env.AGENTMUX_ACP_ACTOR_TOKEN || process.env.AGENTMUX_HOOK_TOKEN) process.exit(3)
for (const [key, value] of Object.entries(JSON.parse(process.env.ACP_RUN_EXPECTED_ENV ?? '{}'))) {
  if (process.env[key] !== value) process.exit(4)
}
const sessionId = process.env.ACP_RUN_NATIVE_HISTORY_ID ?? 'fixture-original-acp-session'
const background = process.env.ACP_RUN_BACKGROUND
const form = process.env.ACP_RUN_REQUEST_FORM
const grok = process.env.ACP_RUN_GROK_INTERACTION
const options = [
  { optionId: 'native-allow-exact', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'native-deny-exact', name: 'Reject once', kind: 'reject_once' }
]
const encodeFrame = frame => JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n'
const send = frame => process.stdout.write(encodeFrame(frame))
const updateFrame = update => ({ method: 'session/update', params: { sessionId, update } })
const update = event => send(updateFrame(event))
const permission = (id, toolCallId) => send({ id, method: 'session/request_permission',
  params: { sessionId, toolCall: { toolCallId, title: 'Original tool permission' }, options } })

const configuration = [
  { id: 'native-mode', name: 'Mode', type: 'select', category: 'mode', currentValue: 'native-ask',
    options: [{ value: 'native-ask', name: 'Ask' }, { value: 'native-plan', name: 'Plan' }] },
  { id: 'native-model', name: 'Model', type: 'select', category: 'model', currentValue: 'native-small',
    options: [{ group: 'available', name: 'Available models', options: [
      { value: 'native-small', name: 'Small' }, { value: 'native-large', name: 'Large' }
    ] }] },
  { id: 'native-verbose', name: 'Verbose', type: 'boolean', currentValue: false }
]

let pendingPrompt, cancelNotified = false
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result, error } = JSON.parse(line)
  appendFileSync(process.env.ACP_RUN_TRACE, JSON.stringify({ pid: process.pid, id, method: method ?? 'client-response', params, result, error }) + '\n')
  const reply = result => send({ id, result })
  if (method === 'initialize') reply({ protocolVersion: background ? 2 : 1,
    ...(process.env.ACP_RUN_AGENT_NAME ? { agentInfo: { name: process.env.ACP_RUN_AGENT_NAME, version: '1' } } : {}),
    ...(background ? { agentInfo: { name: 'antigravity-acp', version: 'agy_acp_server_1.1.1' } } : {}),
    agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} },
    ...(process.env.ACP_RUN_IMAGES === 'enabled' ? { promptCapabilities: { image: true } } : {}) } })
  else if (method === 'session/new') {
    while (!existsSync(process.env.ACP_RUN_RELEASE)) await setTimeout(20)
    reply({ sessionId, configOptions: configuration })
    if (process.env.ACP_RUN_CLOSE_INPUT_SIGNAL) {
      const closed = once(process.stdin, 'close')
      process.stdin.destroy()
      await closed
      try { closeSync(0) } catch (error) { if (error.code !== 'EBADF') throw error }
      appendFileSync(process.env.ACP_RUN_CLOSE_INPUT_SIGNAL, 'native input closed')
      await setTimeout(120_000)
      break
    }
  } else if (method === 'session/resume' && params.sessionId === sessionId && process.env.ACP_RUN_RESUME_RELEASE) {
    while (!existsSync(process.env.ACP_RUN_RESUME_RELEASE)) await setTimeout(20)
    reply(readFileSync(process.env.ACP_RUN_RESUME_RELEASE, 'utf8') === 'mismatch' ? { sessionId: 'fixture-foreign-acp-session' } : {})
  } else if (method === 'session/set_config_option' && params.sessionId === sessionId && typeof id === 'string') {
    if (params.configId === 'native-model' && params.value === 'native-large') {
      if (configuration[1].currentValue === 'native-active') configuration[1].options = []
      configuration[1].currentValue = params.value
      configuration[0].currentValue = 'native-plan'
      while (!existsSync(process.env.ACP_RUN_CONFIGURATION_RELEASE)) await setTimeout(20)
    } else if (params.configId === 'native-verbose' && params.type === 'boolean' && params.value === true) {
      configuration[2].currentValue = true
    } else process.exit(5)
    reply({ configOptions: configuration })
  } else if (method === 'session/prompt' && params.sessionId === sessionId && typeof id === 'string' && background) {
    update({ sessionUpdate: 'agent_message_chunk', messageId: 'native-message', content: { type: 'text', text: 'Prompt reply' } })
    update({ sessionUpdate: 'tool_call', toolCallId: 'background-tool', title: 'Background tool', status: 'in_progress' })
    const result = background === 'rpc-error' ? { id, error: { code: -32077, message: 'Original native refusal' } }
      : { id, result: { stopReason: background === 'refusal' ? 'refusal' : 'end_turn' } }
    const later = [
      updateFrame({ sessionUpdate: 'tool_call_update', toolCallId: 'background-tool', status: 'completed' }),
      updateFrame({ sessionUpdate: 'agent_message_chunk', messageId: 'native-message', content: { type: 'text', text: 'Later update' } }),
      { id: 49, method: 'session/request_permission', params: { sessionId, toolCall: {
        toolCallId: 'interaction_9960062f', title: 'Choose the next option'
      }, options: [
        { optionId: '1', name: 'Same label', kind: 'allow_once' },
        { optionId: '2', name: 'Same label', kind: 'allow_once' },
        ...(background === 'split' ? [{ optionId: '3', name: ' ', kind: 'allow_once' }] : [])
      ] } }
    ]
    if (background === 'joined') {
      const otherId = id.slice(0, -1) + (id.endsWith('a') ? 'b' : 'a')
      send({ id: otherId, error: { code: -32077, message: 'A different native request failed' } })
    }
    if (background === 'split') {
      send(result)
      await setTimeout(20)
      process.stdout.write(later.map(encodeFrame).join(''))
    } else process.stdout.write([result, ...later].map(encodeFrame).join(''))
  } else if (method === undefined && background && id === 49) {
    if (result?.outcome?.outcome !== 'selected' || result.outcome.optionId !== '2') process.exit(6)
  } else if (method === 'session/prompt' && params.sessionId === sessionId && typeof id === 'string' && grok && !pendingPrompt) {
    pendingPrompt = id
    update({ sessionUpdate: 'tool_call', toolCallId: 'grok-active-tool', title: 'Grok working tool', status: 'in_progress' })
  } else if (method === '_x.ai/interject' && params.sessionId === sessionId && grok && pendingPrompt) {
    if (params.text === 'Native rejection') {
      reply({ status: 'rejected' })
      continue
    }
    reply({ status: 'queued' })
    send({ id: 71, method: '_x.ai/ask_user_question', params: { sessionId, mode: 'default',
      toolCallId: 'grok-original-question', questions: [{ id: 'route', question: 'Which route?',
        options: [{ id: 'native-option', label: 'Balanced' }] }] } })
  } else if (method === undefined && grok && id === 71 && pendingPrompt) {
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'grok-active-tool', status: 'completed' })
    send({ id: pendingPrompt, result: { stopReason: 'end_turn' } })
    pendingPrompt = undefined
  } else if (method === 'session/prompt' && params.sessionId === sessionId && typeof id === 'string' && form && !pendingPrompt) {
    pendingPrompt = id
    const paramsForForm = {
      sessionId, mode: 'form', message: 'Answer two questions',
      requestedSchema: { type: 'object', properties: {
        q0: { type: 'string', title: 'Which release?', oneOf: [{ const: 'stable-id', title: 'Stable' }, { const: 'canary-id', title: 'Canary' }] },
        q0__other: { type: 'string', title: 'Custom value' },
        q1: { type: 'string', title: 'What label?', oneOf: [{ const: 'default-label', title: 'Normal' }] },
        q1__other: { type: 'string', title: 'Custom value' }
      } }
    }
    send({ id: 81, method: 'elicitation/create', params: { ...paramsForForm, sessionId: 'different-native-session' } })
    send({ id: 82, method: 'elicitation/create', params: paramsForForm })
  } else if (method === undefined && form && pendingPrompt && id === 81 && error?.code === -32601) {
    continue
  } else if (method === undefined && form && pendingPrompt && id === 82) {
    send({ id: pendingPrompt, result: { stopReason: 'end_turn' } })
    pendingPrompt = undefined
  } else if (method === 'session/prompt' && params.sessionId === sessionId && typeof id === 'string' && !pendingPrompt) {
    const draft = params.prompt?.[0]?.text
    if (draft?.endsWith('Original creation draft\n</msg></amux>') || draft?.endsWith('Original resumed draft') || draft?.includes('Read the original ')) {
      if (process.env.ACP_RUN_NATIVE_HISTORY_ID) {
        const directory = join(homedir(), '.gemini', 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs')
        mkdirSync(directory, { recursive: true })
        const lines = [
          { source: 'USER_EXPLICIT', type: 'USER_INPUT', step_index: 0, content: '<USER_REQUEST>' + draft + '</USER_REQUEST>' },
          { source: 'MODEL', type: 'PLANNER_RESPONSE', step_index: 1, content: 'Original native history reply' }
        ].map(row => JSON.stringify(row)).join('\n') + '\n'
        for (const name of ['transcript.jsonl', 'transcript_full.jsonl']) appendFileSync(join(directory, name), lines)
      }
      reply({ stopReason: 'end_turn' })
    } else {
      pendingPrompt = id
      if (draft?.endsWith('Original structured request\n</msg></amux>')) {
        configuration[0].currentValue = 'native-ask'
        configuration[1].currentValue = 'native-active'
        configuration[1].options[0].options = [{ value: 'native-large', name: 'Large' }]
        configuration[2].currentValue = false
        update({ sessionUpdate: 'config_option_update', configOptions: configuration })
      }
      update({ sessionUpdate: 'agent_message_chunk', messageId: 'original-msg', content: { type: 'text', text: 'ACP fixture ' } })
      update({ sessionUpdate: 'agent_message_chunk', messageId: 'original-msg', content: { type: 'text', text: 'assistant content' } })
      update({ sessionUpdate: 'tool_call', toolCallId: 'original-tool-call', title: 'Original tool activity', status: 'pending' })
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'original-tool-call', status: 'completed' })
      send({ method: 'session/update', params: { sessionId: 'foreign-session', update: { sessionUpdate: 'agent_message_chunk',
        messageId: 'foreign-msg', content: { type: 'text', text: 'Foreign message' } } } })
      update({ sessionUpdate: 'usage_update', used: 34250, size: 137000, cost: { amount: 0.045, currency: 'USD' } })
      update({ sessionUpdate: 'usage_update', used: 50000 })
      send({ method: 'session/update', params: { sessionId: 'foreign-session', update: {
        sessionUpdate: 'usage_update', used: 36000, size: 60000
      } } })
      permission(41, 'original-tool-call')
    }
  } else if (method === 'session/cancel' && params.sessionId === sessionId && id === undefined && pendingPrompt) {
    cancelNotified = true
  } else if (method === undefined && pendingPrompt) {
    if (process.env.ACP_RUN_EXPECTED_ARGS && id === 41 && result?.outcome?.outcome === 'selected' && result.outcome.optionId === 'native-allow-exact') {
      send({ id: pendingPrompt, result: { stopReason: 'end_turn' } })
      pendingPrompt = undefined
    } else if (id === 41 && result?.outcome?.outcome === 'selected' && result.outcome.optionId === 'native-deny-exact') permission('41', 'second-tool-call')
    else if (id === '41' && result?.outcome?.outcome === 'cancelled' && cancelNotified) {
      while (!existsSync(process.env.ACP_RUN_CANCEL_RELEASE)) await setTimeout(20)
      send({ id: pendingPrompt, result: { stopReason: 'cancelled' } })
      pendingPrompt = undefined
      cancelNotified = false
    } else process.exit(4)
  } else process.exit(2)
}
