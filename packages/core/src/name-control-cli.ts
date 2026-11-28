import { expandCliOptionAssignments } from './cli-option-assignments.js'
import { AgentMuxError } from './errors.js'
import { readControlJsonInput } from './cli-json-input.js'
import { NAME_CONTROL_METHODS, parseNameControlParams, type NameControlMethod } from './name-control.js'
import type { AgentMuxCliCommand } from './agentmux-cli-commands.js'
const MEMBER_NAME = 'Use the exact target {reference:{runtimeId,spaceId},regionId,runtimeId,agentSessionId,expectedAdmission:{kind,operationId}} with creation or association admission and object agent or tab. Reach Agent naming uses the authenticated original Coordinator and local owner. Association grants no reverse carrier.'
const CHANGE = 'Use change {kind:"rename",operationId,name,expectedNameRevision,source} with the observed nameRevision and source manual, launch or derived. Set name to null to clear. Use {kind:"confirm",operationId} only to flush the original document without replaying a rename.'
const NAME_HELP = {
  'agent.name.inspect': {
    summary: 'Read a local Session display name or an earlier name operation at the original Core.',
    details: 'JSON {runtimeId,agentSessionId,operationId?}. Supply operationId for the original record. Inspection is independent of Session, creation or Run observation.'
  },
  'agent.name.change': {
    summary: 'Rename a local Session at its original Core or confirm an earlier name save.',
    details: 'JSON {runtimeId,agentSessionId,createOperationId,change}. Keep the original creation operation ID. ' + CHANGE + ' Agent rename separately controls the receiving-client override.'
  },
  'space.member.name.inspect': {
    summary: 'Read a Source member Agent or Tab name and its original revision.',
    details: 'JSON {target,object,operationId?}. ' + MEMBER_NAME + ' Supply operationId to inspect a prior change.'
  },
  'space.member.name.change': {
    summary: 'Rename the admitted Source member Agent or Tab, or confirm its original save.',
    details: 'JSON {target,object,change}. ' + MEMBER_NAME + ' ' + CHANGE
  }
}

export const NAME_CONTROL_CLI_COMMANDS: readonly AgentMuxCliCommand[] = (Object.keys(NAME_CONTROL_METHODS) as NameControlMethod[]).map(method => ({
  method, usage: '--input FILE|-', flags: { '--input': 'data' },
  summary: NAME_HELP[method].summary,
  details: NAME_HELP[method].details + ' No Run is required. Observing a name or prior operation cannot acknowledge an earlier write. Native Provider name synchronization is separate.',
  parse: async args => {
    args = expandCliOptionAssignments(args)
    if (args.length !== 2 || args[0] !== '--input' || !args[1]) throw new AgentMuxError('Use the original name --input FILE|- exactly once; read --help.', 'INVALID_CLI_ARGUMENT')
    return parseNameControlParams(method, await readControlJsonInput(args[1], 'Original qualified name'))
  }
}))
