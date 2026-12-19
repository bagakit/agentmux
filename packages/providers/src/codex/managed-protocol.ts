import { codexTimingConfig } from './decode-timing.js'

export type CodexManagedThreadConfiguration = { sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'; approvalPolicy?: 'on-request' | 'never'; model?: string; cwd?: string }
export type CodexManagedResume = CodexManagedThreadConfiguration & { threadId: string }
export type CodexManagedRunPlan = { command: string; serverConfig: string[]; frontendArgs: string[]; steer?: false; timing?: true; optOutNotificationMethods?: string[] } &
  ({ create: CodexManagedThreadConfiguration; historyMode?: 'legacy'; resume?: never } |
    { resume: CodexManagedResume; create?: never; historyMode?: never })

export const codexFrontendJoinParams = (threadId: string) => ({ threadId, excludeTurns: true })

// Discovery and the actual request use the same parameters. A terminal join
// does not carry the workspace or overrides of the initial resume request.
export function codexManagedThreadParams(plan: CodexManagedRunPlan, cwd: string, timing?: typeof codexTimingConfig) {
  const bypass = plan.frontendArgs.includes('--dangerously-bypass-hook-trust')
  return { ...(plan.resume ?? plan.create), cwd,
    ...(bypass || timing ? { config: { ...(bypass ? { bypass_hook_trust: true } : {}), ...timing } } : {}),
    ...(plan.resume ? codexFrontendJoinParams(plan.resume.threadId) :
      { threadSource: 'user', ...(plan.historyMode ? { historyMode: plan.historyMode } : {}) }) }
}

/** The launch contract is narrower than the whole app-server API. Optional
 * operations (images, queue, settings) still have their own live checks. */
export type CodexLaunchCapabilities = { create: boolean; resume: boolean; steer: boolean; timing?: true; optOutNotificationMethods?: string[] }

type Schema = {
  properties?: Record<string, Schema>
  additionalProperties?: boolean | Schema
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

// The retained initialization client consumes settings and turn boundaries only.
// Suppress only known high-volume data on its own connection, never on the TUI.
const outputMethods = [
  'item/started', 'item/completed', 'item/agentMessage/delta', 'item/plan/delta',
  'item/reasoning/summaryTextDelta', 'item/reasoning/summaryPartAdded', 'item/reasoning/textDelta',
  'item/commandExecution/outputDelta', 'item/fileChange/outputDelta', 'item/fileChange/patchUpdated',
  'item/mcpToolCall/progress', 'turn/diff/updated', 'turn/plan/updated', 'thread/tokenUsage/updated'
]

function declaredOutputMethods(defs: Record<string, Schema>): string[] {
  const field = defs.InitializeParams?.properties?.capabilities
  const optOut = defs.InitializeCapabilities?.properties?.optOutNotificationMethods
  if (!(refers(field, 'InitializeCapabilities') || Array.isArray(field?.anyOf) && field.anyOf.some(item => refers(item, 'InitializeCapabilities'))) ||
      !permits(optOut, 'array') || optOut?.items?.type !== 'string' || optOut.items.enum ||
      !Array.isArray(defs.ServerNotification?.oneOf)) return []
  const declared = new Set(defs.ServerNotification.oneOf.flatMap(item => item?.properties?.method?.enum ?? []))
  return outputMethods.filter(method => declared.has(method))
}

/** Read generated v2 request/response declarations, never human help text.
 * New optional fields are harmless. A new mandatory parameter we do not send
 * makes only that operation unavailable. Runtime identity and ACKs stay live. */
export function codexLaunchCapabilities(document: unknown, plan?: CodexManagedRunPlan): CodexLaunchCapabilities {
  const defs = (document as { definitions?: Record<string, Schema> } | null)?.definitions
  const none = { create: false, resume: false, steer: false } as const
  if (!defs || !Array.isArray(defs.ClientRequest?.oneOf)) return none
  const requests = defs.ClientRequest.oneOf
  const has = (name: string, ...fields: string[]) =>
    fields.every(key => Object.hasOwn(defs[name]?.properties ?? {}, key))
  const rpc = (method: string, name: string, sent: string[]) => {
    const params = name + 'Params'
    return requests.some(item => item.properties?.method?.enum?.includes(method) && refers(item.properties?.params, params)) &&
      has(params, ...sent) && (defs[params]?.required ?? []).every(key => sent.includes(key))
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
      !input('TurnStartParams') ||
      !refers(defs.TurnStartResponse?.properties?.turn, 'Turn') || !permits(defs.Turn?.properties?.id, 'string')) return none

  const resumeParams = defs.ThreadResumeParams?.properties
  if (!rpc('thread/resume', 'ThreadResume', Object.keys(codexFrontendJoinParams(''))) ||
      !permits(resumeParams?.threadId, 'string') || !permits(resumeParams?.excludeTurns, 'boolean') ||
      !refers(defs.ThreadResumeResponse?.properties?.thread, 'Thread')) return none

  const steer = rpc('turn/steer', 'TurnSteer', ['threadId', 'expectedTurnId', 'input', 'clientUserMessageId']) &&
    input('TurnSteerParams') && permits(defs.TurnSteerParams?.properties?.expectedTurnId, 'string') &&
    permits(defs.TurnSteerResponse?.properties?.turnId, 'string')
  // A clock is optional. Only the selected operation's open config map can
  // carry it. Never qualify a missing required field through observation.
  const selected = plan?.resume ? defs.ThreadResumeParams : defs.ThreadStartParams
  const config = selected?.properties?.config
  const timing = !!plan && permits(config, 'object') && config?.additionalProperties === true &&
    !config.properties && !config.required?.length && !selected?.required?.includes('config')
  const configured = (candidate: CodexManagedRunPlan) => {
    const name = candidate.resume ? 'ThreadResume' : 'ThreadStart'
    const params = codexManagedThreadParams(candidate, '', timing && candidate === plan ? codexTimingConfig : undefined)
    const response = name + 'Response'
    const echoed = ['cwd', 'model', 'approvalPolicy', 'sandbox'].filter(key => Object.hasOwn(params, key))
    return rpc(candidate.resume ? 'thread/resume' : 'thread/start', name, Object.keys(params)) &&
      refers(defs[response]?.properties?.thread, 'Thread') && has(response, ...echoed)
  }
  // A diagnostic without a specific launch reports the two default operations.
  const base = { command: '', serverConfig: [], frontendArgs: [] }
  const resume = configured(plan?.resume ? plan : { ...base, resume: { threadId: '' } })
  const start = defs.ThreadStartParams?.properties
  const accepts = (schema: Schema | undefined, value: string) => {
    const field = schema?.anyOf?.find(item => item.type !== 'null') ?? (schema?.allOf?.length === 1 ? schema.allOf[0] : schema)
    const definition = field?.$ref?.startsWith('#/definitions/') ? defs[field.$ref.slice('#/definitions/'.length)] : field
    return !!definition && (definition.enum ? definition.enum.includes(value) : permits(definition, 'string'))
  }
  const create = configured(plan?.create ? plan : { ...base, create: {}, historyMode: 'legacy' }) &&
    accepts(start?.threadSource, 'user') && accepts(start?.historyMode, 'legacy') && accepts(thread.historyMode, 'legacy')
  const optOutNotificationMethods = plan ? declaredOutputMethods(defs) : []
  return { create, resume, steer, ...(timing ? { timing: true } : {}),
    ...(optOutNotificationMethods.length ? { optOutNotificationMethods } : {}) }
}
