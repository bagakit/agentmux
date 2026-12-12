/** The launch contract is narrower than the whole app-server API. Optional
 * operations (images, queue, settings) still have their own live checks. */
export type CodexLaunchCapabilities = { create: 'materialized-history' | 'direct' | false; resume: boolean }

type Schema = {
  properties?: Record<string, Schema>
  type?: string | string[]
  enum?: unknown[]
  required?: string[]
  items?: Schema
  $ref?: string
  anyOf?: Schema[]
  allOf?: Schema[]
  oneOf?: Schema[]
}

const refers = (schema: Schema | undefined, name: string) => schema?.$ref === '#/definitions/' + name
const permits = (field: Schema | undefined, type: string) =>
  field?.type === type || Array.isArray(field?.type) && field.type.includes(type)

/** Read generated v2 request/response declarations, never human help text.
 * New optional fields are harmless. A new mandatory parameter we do not send
 * makes only that operation unavailable. Runtime identity and ACKs stay live. */
export function codexLaunchCapabilities(document: unknown): CodexLaunchCapabilities {
  const defs = (document as { definitions?: Record<string, Schema> } | null)?.definitions
  const none = { create: false, resume: false } as const
  if (!defs || !Array.isArray(defs.ClientRequest?.oneOf)) return none
  const requests = defs.ClientRequest.oneOf
  const has = (name: string, ...fields: string[]) =>
    fields.every(key => Object.hasOwn(defs[name]?.properties ?? {}, key))
  const rpc = (method: string, name: string, sent: string[], optional: string[] = []) => {
    const params = name + 'Params'
    return requests.some(item => item.properties?.method?.enum?.includes(method) && refers(item.properties?.params, params)) &&
      has(params, ...sent, ...optional) && (defs[params]?.required ?? []).every(key => sent.includes(key))
  }
  const input = (name: string) => {
    const params = defs[name]?.properties
    return permits(params?.threadId, 'string') && permits(params?.clientUserMessageId, 'string') &&
      permits(params?.input, 'array') && refers(params?.input?.items, 'UserInput')
  }
  const text = defs.UserInput?.oneOf?.find(item => item.properties?.type?.enum?.includes('text'))
  if (!rpc('initialize', 'Initialize', ['clientInfo', 'capabilities']) ||
      !permits(defs.InitializeCapabilities?.properties?.experimentalApi, 'boolean') ||
      !permits(text?.properties?.text, 'string') || text?.required?.some(key => !['text', 'type'].includes(key))) return none

  const thread = defs.Thread?.properties
  if (!permits(thread?.id, 'string') || !permits(thread?.sessionId, 'string') ||
      !permits(thread?.canAcceptDirectInput, 'boolean') || !thread?.status ||
      !rpc('account/read', 'GetAccount', ['refreshToken']) || !has('GetAccountResponse', 'account', 'requiresOpenaiAuth') ||
      !rpc('thread/read', 'ThreadRead', ['threadId', 'includeTurns']) || !refers(defs.ThreadReadResponse?.properties?.thread, 'Thread') ||
      !rpc('turn/start', 'TurnStart', ['threadId', 'input', 'clientUserMessageId']) ||
      !rpc('turn/steer', 'TurnSteer', ['threadId', 'expectedTurnId', 'input', 'clientUserMessageId']) ||
      !input('TurnStartParams') || !input('TurnSteerParams') ||
      !refers(defs.TurnStartResponse?.properties?.turn, 'Turn') || !permits(defs.Turn?.properties?.id, 'string') ||
      !permits(defs.TurnSteerResponse?.properties?.turnId, 'string')) return none

  const options = ['approvalPolicy', 'sandbox', 'model', 'config']
  const response = (name: string) => refers(defs[name]?.properties?.thread, 'Thread') &&
    has(name, 'cwd', 'approvalPolicy', 'sandbox', 'model')
  const resume = rpc('thread/resume', 'ThreadResume', ['threadId', 'cwd', 'excludeTurns'], options) && response('ThreadResumeResponse')
  const create = rpc('thread/start', 'ThreadStart', ['cwd', 'threadSource', 'historyMode'], options) && response('ThreadStartResponse') &&
    defs.ThreadHistoryMode?.enum?.includes('legacy') &&
    defs.ThreadStartParams?.properties?.historyMode?.anyOf?.some(s => refers(s, 'ThreadHistoryMode')) &&
    thread.historyMode?.allOf?.some(s => refers(s, 'ThreadHistoryMode'))
  return { create: create ? 'materialized-history' : false, resume }
}
