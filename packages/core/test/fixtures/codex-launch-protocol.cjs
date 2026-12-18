// The private CLI peers share one small wire declaration. The installed CLI
// suite exercises the actual generator and independently mutates its output.
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

const args = process.argv.slice(2)
if (args.includes('--help') && args[0] === '--remote') process.exit(0)
if (args.includes('generate-json-schema') && args.includes('app-server')) {
  const string = { type: 'string' }
  const boolean = { type: 'boolean' }
  const ref = name => ({ $ref: '#/definitions/' + name })
  const object = properties => ({ properties })
  const input = { threadId: string, clientUserMessageId: string, input: { type: 'array', items: ref('UserInput') } }
  const config = { type: ['object', 'null'], additionalProperties: true }
  const configuration = { cwd: string, model: string, approvalPolicy: {}, sandbox: {} }
  const response = object({ ...configuration, thread: ref('Thread') })
  const requests = []
  const definitions = {
    ClientRequest: { oneOf: requests },
    InitializeCapabilities: object({ experimentalApi: boolean }),
    Thread: object({ id: string, sessionId: string, status: {}, canAcceptDirectInput: boolean, historyMode: { allOf: [ref('ThreadHistoryMode')] } }),
    ThreadHistoryMode: { enum: ['legacy'] },
    Turn: object({ id: string }),
    UserInput: { oneOf: [object({ type: { enum: ['text'] }, text: string })] }
  }
  function rpc(method, name, params, result) {
    requests.push(object({ method: { enum: [method] }, params: ref(name + 'Params') }))
    definitions[name + 'Params'] = object(params)
    definitions[name + 'Response'] = result
  }
  rpc('initialize', 'Initialize', { clientInfo: {}, capabilities: ref('InitializeCapabilities') }, object({}))
  rpc('account/read', 'GetAccount', { refreshToken: boolean }, object({ account: {}, requiresOpenaiAuth: boolean }))
  rpc('thread/read', 'ThreadRead', { threadId: string, includeTurns: boolean }, object({ thread: ref('Thread') }))
  rpc('thread/start', 'ThreadStart', { ...configuration, config, threadSource: string, historyMode: { anyOf: [ref('ThreadHistoryMode')] } }, response)
  rpc('thread/resume', 'ThreadResume', { ...configuration, config, threadId: string, excludeTurns: boolean }, response)
  rpc('turn/start', 'TurnStart', input, object({ turn: ref('Turn') }))
  rpc('turn/steer', 'TurnSteer', { ...input, expectedTurnId: string }, object({ turnId: string }))
  writeFileSync(join(args[args.indexOf('--out') + 1], 'codex_app_server_protocol.v2.schemas.json'), JSON.stringify({ definitions }))
  process.exit(0)
}
