import { expandCliOptionAssignments } from './cli-option-assignments.js'
import { readControlJsonInput } from './cli-json-input.js'
import { parseScheduleRpcParams, type ScheduleMethod } from './public-rpc-schedules.js'
import { rpcRecord } from './rpc-data.js'
import { AgentMuxError } from './errors.js'
import type { AgentMuxCliCommand } from './agentmux-cli-commands.js'

/** JSON stdin preserves exact target, civil policies, original message and business operation ID. */
export const AGENTMUX_SCHEDULE_CLI_COMMANDS: Readonly<Record<string, AgentMuxCliCommand>> = Object.fromEntries(
  (['catalog','subscribe','list','inspect','history','create','update','migrate','occurrence','pause','resume','cancel'] as const).map(action => {
    const method = (action === 'occurrence' ? 'schedule.occurrence.edit' : `schedule.${action}`) as ScheduleMethod
    const option = action === 'create' ? { flag: '--display-title', field: 'displayTitle', value: '<TITLE>' }
      : action === 'update' ? { flag: '--scope', field: 'scope', value: 'single|future|all' } : undefined
    const usage = action === 'catalog' ? '' : action === 'list' ? '[--self | --data <FILE|->]'
      : '--data <FILE|->' + (option ? ` [${option.flag} ${option.value}]` : '')
    const command = method.replaceAll('.', ' ')
    return [command, { method, usage,
      summary: ({ catalog: 'Discover official and third-party Schedule definitions on the original Host.', subscribe: 'Subscribe a Mote or exact Agent to a versioned Schedule definition.', list: 'List your own or an explicitly selected set of saved arrangements.', inspect: 'Inspect an arrangement or original operation.', history: 'Read original scheduled inputs or Mote assignment publications.', create: 'Save a calendar, one-shot or repeating message.', update: 'Edit one future prompt by default. Choose future or all for a series.', migrate: 'Continue the original direct arrangement in a Thread on its confirmed Space.', occurrence: 'Move, skip or restore one future occurrence of a repeating arrangement.', pause: 'Pause an arrangement.', resume: 'Resume its original due occurrence.', cancel: 'Cancel future occurrences without stopping the Agent.' })[action],
      details: ({
        catalog: 'Read-only. Use the exact returned definition reference in schedule subscribe. Review any plugin issues before choosing a definition.',
        subscribe: 'Input: {mote:{target:{spaceId,zoneId,expectedResource:{hostId,workspaceId,workspacePath}},thread?:"reuse"|"shared"|"per-occurrence"},definition:{pluginId,version,scheduleId,digest},operationId,inputEpoch?,timing?}. For direct Session scheduling use target:{hostId,agentSessionId,providerId,workspacePath} in place of mote. Read agent input epoch --host HOST on the original execution Host before freezing the request. Include inputEpoch unless confirmed null. Keep the original value or absence on retries. The default reuse keeps one Thread for this rule. Use shared to join the same Mote’s Automation Thread across schedules and hooks. Copy the full definition reference from schedule catalog. Omit timing to use the catalog default, or supply {everyMs} or a repeating {calendar}. Inspect an unknown result with the same operationId. Use schedule pause/resume/cancel with the returned original schedule.',
        list: 'Use --self as an authenticated Agent. The original Host reads the current Agent or the Mote it currently leads. Agent-owned arrangements follow a confirmed successor Session. Select that current Session for an explicit target query. Read agentScope for its confirmed Agent binding, selfScope for the effective address and any role issue, and moteScope for Mote directory coverage. Within a self page, active arrangements come first by nextCheckAt. Use loopId to inspect an exact arrangement. Omit arguments for the connected Host list, or pass exactly one JSON selector: {self:true}, {target:{hostId,agentSessionId,providerId,workspacePath}}, {scope:{hostId,workspacePath}}, or {mote:{spaceId,zoneId,expectedResource:{hostId,workspaceId,workspacePath}}}. Each request accepts limit (1–128) and cursor. Continue with the same selector and the returned nextCursor until it is absent. Example JSON: {"self":true,"limit":20}',
        inspect: 'Input: exactly one {scheduleId} or {operationId}. Original-operation inspection is read-only and never redelivers. Example JSON: {"operationId":"ORIGINAL_OPERATION"}',
        history: 'Input: {scheduleId,from,to,limit?,cursor?}. Use Unix milliseconds, inclusive from and exclusive to, with a window up to 48 hours. Confirmed terminal entries include execution (executed or failed). Unresolved entries retain their original delivery and nativeResult. Pages list receipts in descending occurrence order with limit 1–100 (default 25). Continue with the same window and its original nextCursor. A user or device queries the original schedule Host. The confirmed coordinating Mote Main can also query its own assignments. Read coverage first. Internal Mote Threads and direct Session inputs use recorded-inputs. Thread entries carry agentSessionId and threadId. Published Mote assignments use recorded-publications and return occurrenceAt, conversationId and messageId in publications. For summary windows up to 43 days add bucketStarts with 1–168 increasing UTC starts beginning at from. Native history groups up to 256 original inputs per page by delivery and nativeState. Published assignments return publicationBuckets with complete counts of retained publications in one page. Unconfirmed coverage is distinct from an empty recorded range. Reading never starts, changes or redelivers an arrangement. Example JSON: {"scheduleId":"EXACT_SCHEDULE","from":3600000,"to":7200000}',
        create: 'Input: {target:{hostId,agentSessionId,providerId,workspacePath},prompt,operationId,inputEpoch?,displayTitle?}. For new Agent-created schedules, supply a meaningful public title with displayTitle in JSON or --display-title <TITLE>. Use the requested public name or write a short action and subject in the user’s language, for example “Review release notes”. Never copy or summarize private instructions. One line, 1–80 Unicode code points. Optional for compatibility. Preserve the original value or omission on retries. For Mote work replace target with mote:{target:{spaceId,zoneId,expectedResource:{hostId,workspaceId,workspacePath}},thread?:"reuse"|"shared"|"per-occurrence"}. The default reuse keeps a dedicated Thread. Use shared to join the same Mote’s Automation Thread across schedules and hooks. Mote work uses the saved Executor policy and takes no quiet check-in. For either target read agent input epoch --host HOST on the original execution Host before freezing the request. Include inputEpoch unless confirmed null. Keep the original value or absence on retries. Earlier storage cuts remain unconfirmed. Create an independent explicit arrangement for new work. Include exactly one {afterMs}, {everyMs}, or {calendar}. Calendar common fields: {kind,timezone,time,policies:{gap:"skip",fold:"earlier"|"later",monthEnd:"clamp",overdue:"latest"}}. Choose kind once with date:YYYY-MM-DD; daily with no extra fields; weekly with weekday:1..7 (Monday..Sunday); monthly with day:1..31; yearly with month:1..12 and day:1..31. time is HH:mm and timezone is an IANA name. Calendar uses gap skip, explicit fold earlier/later, month-end clamp and overdue latest. afterMs is a positive safe integer; everyMs is whole-minute milliseconds, at least 60000. Only calendar supports explicit person/device opt-in checkIn:{silenceMs,minIntervalMs,dailyBudget,quiet:{start,end}}; both intervals are 5 minutes–30 days, dailyBudget is 1–3 and quiet endpoints are distinct HH:mm in the calendar timezone. Omission disables check-in; it requires confirmed conversation context and a genuine human reply before another question. Example JSON: {"target":{"hostId":"local","agentSessionId":"EXACT_SESSION","providerId":"EXACT_PROVIDER","workspacePath":"/exact/workspace"},"calendar":{"kind":"weekly","weekday":1,"timezone":"Etc/UTC","time":"09:00","policies":{"gap":"skip","fold":"earlier","monthEnd":"clamp","overdue":"latest"}},"prompt":"Continue the authorized original task.","displayTitle":"Weekly review","operationId":"ORIGINAL_OPERATION"}',
        update: 'Input: {scheduleId,expectedRevision,operationId,scope?,originalAt?} plus exactly one of everyMs or prompt. Supply scope once in JSON or --scope. single (default) selects originalAt or the next scheduled occurrence. future starts today or on the selected occurrence day. all covers the remaining series. Single edits take precedence. Due and claimed occurrences are read-only. Interval edits require future or all. A user or device may revise a plain direct or ordinary Thread prompt. Inspect the same operation ID and retry the unchanged request if preparation is held. Example JSON: {"scheduleId":"EXACT_SCHEDULE","expectedRevision":1,"operationId":"ORIGINAL_OPERATION","scope":"future","everyMs":300000}',
        migrate: 'Input: {scheduleId,expectedRevision,operationId,prompt?} and exactly one of mote or space. Supply the confirmed original {spaceId,zoneId,expectedResource:{hostId,workspaceId,workspacePath}}. Preserves the arrangement, time rule, original Run history and pause state. The original Mote Main or an authenticated user/device can migrate. Inspect and retry the same operation after an unconfirmed response.',
        occurrence: 'Input: {scheduleId,expectedRevision,operationId,originalAt,change}. originalAt is the original planned Unix millisecond, including for a moved occurrence. Set change to {kind:"move",at}, {kind:"skip"}, or {kind:"restore"}. Use the live revision, then retry the same operationId and input if its confirmation is unknown.',
        pause: 'Input: {scheduleId,expectedRevision,operationId}; use the observed revision. Example JSON: {"scheduleId":"EXACT_SCHEDULE","expectedRevision":1,"operationId":"ORIGINAL_OPERATION"}',
        resume: 'Input: {scheduleId,expectedRevision,operationId}; use the observed revision. Example JSON: {"scheduleId":"EXACT_SCHEDULE","expectedRevision":1,"operationId":"ORIGINAL_OPERATION"}',
        cancel: 'Input: {scheduleId,expectedRevision,operationId}; use the observed revision. Example JSON: {"scheduleId":"EXACT_SCHEDULE","expectedRevision":1,"operationId":"ORIGINAL_OPERATION"}'
      })[action] + (['catalog', 'list', 'inspect', 'history'].includes(action) ? '' : '\nThe returned schedule.loopId is the scheduleId selector; keep creationOperationId/lastMutation.operationId as separate operation identities. Mutations require the original operationId; edit/lifecycle operations also require the observed expectedRevision. Unknown delivery retains the original operation; inspect it without automatic replay. Delivery requires the original Host and target Runtime to be online. The Host checks once per second, not as a real-time alarm. Relative timing freezes an absolute deadline at admission; original-operation retry and pause/resume keep that deadline. Pause stops delivery, not time. Repeating cadence collapses missed occurrences to the latest; update preserves the original deadline and claimed input. managedSource, when returned, identifies the original configuration owner and binding revision; Agent callers cannot establish standing Host maintenance source.'),
      flags: action === 'catalog' ? {} : action === 'list' ? { '--self': 'boolean', '--data': 'data' }
        : option ? { [option.flag]: 'value', '--data': 'data' } : { '--data': 'data' },
      parse: async (args: readonly string[]) => {
        args = expandCliOptionAssignments(args)
        if (args.length === 0 && (action === 'list' || action === 'catalog')) return {}
        if (action === 'list' && args.length === 1 && args[0] === '--self') return { self: true }
        if (action === 'catalog') throw new AgentMuxError('The Schedule catalog takes no arguments.', 'INVALID_CLI_ARGUMENT')
        let input: unknown
        if (args.length === 2 && args[0] === '--data') {
          input = await readControlJsonInput(args[1]!, 'Schedule')
        } else if (option && args.length === 4 && (
          args[0] === '--data' && args[2] === option.flag || args[0] === option.flag && args[2] === '--data'
        )) {
          const dataFirst = args[0] === '--data'
          const data = rpcRecord(await readControlJsonInput(args[dataFirst ? 1 : 3]!, 'Schedule'), undefined, 'INVALID_CLI_ARGUMENT')
          if (Object.hasOwn(data, option.field)) throw new AgentMuxError(`Specify ${option.field} only once.`, 'INVALID_CLI_ARGUMENT')
          input = { ...data, [option.field]: args[dataFirst ? 3 : 1] }
        } else throw new AgentMuxError(`Use ${command} ${usage}.`, 'INVALID_CLI_ARGUMENT')
        return parseScheduleRpcParams(method, input) as unknown as Record<string, unknown>
      } } satisfies AgentMuxCliCommand]
  })
)

export const AGENTMUX_SCHEDULE_RESULT_CLI_COMMANDS: readonly AgentMuxCliCommand[] = [
  {
    method: 'schedule.timeline', usage: '[--data <FILE|->]',
    summary: 'Read the Personal timeline ledger in Recall by original journal day, newest first.',
    details: 'Optional JSON {scheduleId?,from?,to?,limit?,cursor?}. Dates are inclusive YYYY-MM-DD. Limit 1–50, default 20. Continue with the same filters and nextCursor. An authorized person or device can read across arrangements. A private Main must specify its original direct scheduleId. Use the entry reference with schedule result read. Configure agentmux.builtins/personal-trajectory through schedule subscribe with the current private Main target, then pause or resume by schedule ID.',
    flags: { '--data': 'data' },
    parse: async args => args.length ? scheduleResultInput('schedule.timeline')(args) : {}
  },
  {
    method: 'schedule.result.read', usage: '--data <FILE|->', summary: 'Read a reported result for one original subscription occurrence.',
    details: 'Input: {scheduleId,occurrenceAt,inputOperationId}. A null record means no saved report at that exact address.',
    flags: { '--data': 'data' },
    parse: scheduleResultInput('schedule.result.read')
  },
  {
    method: 'schedule.result.publish', usage: '--data <FILE|->', summary: 'Save the original reporting Agent’s result for one exact subscription occurrence.',
    details: 'Input: {reference:{scheduleId,occurrenceAt,inputOperationId},result}. The original reporting Agent uses {kind:"summary",summary,sources}, {kind:"no-candidate",reason}, or {kind:"method-candidate",problem,method,scope,falsifier,sources,replaces?}. Personal timeline summaries may include observations (1–32), each {day:YYYY-MM-DD,kind:observation|inference|correction|withdrawal,text,sources}, with up to 1024 UTF-16 units of text and references drawn from the summary sources. Sources are original evidence references. The same immutable report can be retried by its original Run. Read the original result when acknowledgement is unknown.',
    flags: { '--data': 'data' },
    parse: scheduleResultInput('schedule.result.publish')
  }
]

function scheduleResultInput(method: 'schedule.timeline' | 'schedule.result.read' | 'schedule.result.publish') {
  return async (args: readonly string[]) => {
    const input = expandCliOptionAssignments(args)
    if (input.length !== 2 || input[0] !== '--data') throw new AgentMuxError('Schedule result commands accept exactly --data <FILE|->.', 'INVALID_CLI_ARGUMENT')
    return parseScheduleRpcParams(method, await readControlJsonInput(input[1]!, 'Schedule result'))
  }
}
