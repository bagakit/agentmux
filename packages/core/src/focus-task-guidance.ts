import { AgentMuxError } from './errors.js'
import { encodeAmuxText, getAmuxProtocolTemplate, renderAmuxProtocol } from './amux-protocol.js'
import { formatAmuxFocusReference, readAmuxSourceReference } from './amux-protocol-definition.js'
import { FOCUS_READ_MAX_REFERENCES, parseFocusParams, parseFocusTaskReference,
  type AgentMuxFocusReadParams, type AgentMuxFocusTaskReference } from './focus-control.js'
import { guideSharedFocusTaskHandoff } from './generated/agentmux-guides.js'
import { guideText } from './guide-text.js'

const legacyHandoffPrefix = () => guideText(guideSharedFocusTaskHandoff) + '\n\nExact Focus reads ('

/** Keep the complete logical cohort; the public per-read budget is not a task limit. */
export function focusTaskReadInputs(reference: AgentMuxFocusTaskReference): AgentMuxFocusReadParams[] {
  const task = parseFocusTaskReference(reference)
  if (task.selection.kind === 'all' || task.selection.references.length === 0) {
    return [parseFocusParams('focus.read', task)]
  }
  const inputs: AgentMuxFocusReadParams[] = []
  for (let offset = 0; offset < task.selection.references.length; offset += FOCUS_READ_MAX_REFERENCES) {
    inputs.push(parseFocusParams('focus.read', { scope: task.scope, selection: { kind: 'members',
      references: task.selection.references.slice(offset, offset + FOCUS_READ_MAX_REFERENCES) } }))
  }
  return inputs
}

const shellQuote = (value: string): string => "'" + value.replaceAll("'", "'\"'\"'") + "'"

/** POSIX shell data encoding; the executable comes from the original managed environment. */
export function focusReadCommand(input: AgentMuxFocusReadParams): string {
  const parsed = parseFocusParams('focus.read', input)
  return `printf '%s' ${shellQuote(JSON.stringify(parsed))} | "$AGENTMUX_CLI" focus read --input -`
}

function displayIdentity(value: string): string {
  return value.replace(/[%/\u0001-\u001f（）、：]/gu, character => encodeURIComponent(character))
}

const unknownCategory = getAmuxProtocolTemplate('focus-reference', 'unknown')
const explicitSelection = getAmuxProtocolTemplate('focus-reference', 'explicit')

/** Project the original selection once. Keep the empty bucket distinct from a literal category ID. */
function focusReferenceBody({ scope, selection }: AgentMuxFocusTaskReference, legacy = false): string {
  const group = scope.kind === 'selection' ? explicitSelection : scope.kind === 'project'
    ? renderAmuxProtocol('focus-reference', 'project', { project: displayIdentity(scope.projectSpaceId), host: displayIdentity(scope.hostId) })
    : renderAmuxProtocol('focus-reference', 'collection', {
      categories: scope.categorySpaceIds.map(id => !legacy && id === unknownCategory ? encodeURIComponent(id) : displayIdentity(id)).join('、') || unknownCategory,
      host: displayIdentity(scope.hostId)
    })
  const members = selection.kind === 'all' ? getAmuxProtocolTemplate('focus-reference', 'all')
    : selection.references.map(({ hostId, contextId }) => `${displayIdentity(hostId)}/${displayIdentity(contextId)}`).join('、') || getAmuxProtocolTemplate('focus-reference', 'empty')
  return renderAmuxProtocol('focus-reference', 'selection', { group, members })
}

export function focusTaskHandoffNote(reference: AgentMuxFocusTaskReference): string {
  return formatAmuxFocusReference(focusReferenceBody(parseFocusTaskReference(reference)))
}

/** The exact, standalone AMUX declaration is data; a neighboring task or example is never selected. */
export function parseFocusHandoffNote(text: string): AgentMuxFocusTaskReference {
  const invalid = (): never => { throw new AgentMuxError('Pass the complete original Focus amux:ref block to --ref, or its exact scope and selection to --input.', 'INVALID_CLI_ARGUMENT') }
  const note = readAmuxSourceReference(text.replaceAll('\r\n', '\n').replace(/\n$/u, ''))
  if (note?.kind !== 'focus-selection' || note.tail) return invalid()
  // Normalize only the frozen heading. IDs and the selected members remain
  // byte-for-byte subject to the original producer's encoding check below.
  const encodedBody = note.encodedBody.replace(/^Collection 类别 Space ID：/u, '话题所属项目 Space ID：')
  const body = encodedBody.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&#13;', '\r').replaceAll('&amp;', '&')
  const [scopeLine, selectionLine, ...extra] = body.split('\n')
  const members = /^所选 Focus 成员：(.+)$/u.exec(selectionLine ?? '')?.[1]
  if (!members || extra.length) return invalid()
  const decode = (id: string): string => {
    try { return decodeURIComponent(id) } catch { return invalid() }
  }
  const legacy = note.entry === 'focus read --help'
  let scope: AgentMuxFocusTaskReference['scope']
  if (!legacy && scopeLine === explicitSelection) scope = { kind: 'selection' }
  else {
    const lines = /^(项目 Space ID|话题所属项目 Space ID)：([^（]+)（Host：([^）]+)）$/u.exec(scopeLine ?? '')
    if (!lines) return invalid()
    const label = lines[1]!, group = lines[2]!, hostId = decode(lines[3]!)
    if (legacy && label === '话题所属项目 Space ID' && group === unknownCategory) {
      throw new AgentMuxError('This older Focus reference can denote two different topic groups. Use focus read --input with the original typed scope and selection.', 'INVALID_CLI_ARGUMENT')
    }
    scope = label === '项目 Space ID' ? { kind: 'project', hostId, projectSpaceId: decode(group) }
      : { kind: 'collection', hostId, categorySpaceIds: group === unknownCategory ? [] : group.split('、').map(decode) }
  }
  const selection = members === getAmuxProtocolTemplate('focus-reference', 'all') ? { kind: 'all' }
    : { kind: 'members', references: members === getAmuxProtocolTemplate('focus-reference', 'empty') ? [] : members.split('、').map(member => {
      const pair = member.split('/')
      if (pair.length !== 2) return invalid()
      return { hostId: decode(pair[0]!), contextId: decode(pair[1]!) }
    }) }
  const task = parseFocusTaskReference({ scope, selection }, 'INVALID_CLI_ARGUMENT')
  // Only accept the producer's encoding. In particular an unescaped delimiter cannot reshape an ID.
  if (encodeAmuxText(focusReferenceBody(task, legacy)) !== encodedBody) return invalid()
  return task
}

export function focusReferenceReadCommand(task: AgentMuxFocusTaskReference): string {
  return `printf '%s' ${shellQuote(focusTaskHandoffNote(task))} | "$AGENTMUX_CLI" focus read --ref -`
}

/** A cleared draft can also own a saved note from the previous Focus handoff format. */
export function isFocusTaskHandoffNote(note: string): boolean {
  const reference = readAmuxSourceReference(note)
  return (reference?.kind === 'focus-selection' && reference.tail === '') || note.startsWith(legacyHandoffPrefix())
}

/** Check the exact selection encoded by the former producer before reusing its saved note. */
export function matchesLegacyFocusTaskNote(task: AgentMuxFocusTaskReference, note: string, withMoteGuidance = false): boolean {
  const start = note.lastIndexOf(legacyHandoffPrefix())
  if (start !== 0 && (!withMoteGuidance || start < 2 || note.slice(start - 2, start) !== '\n\n')) return false
  const inputs = focusTaskReadInputs(task)
  const batches = inputs.length === 1 ? 'batch' : 'batches'
  return note.slice(start) === `${legacyHandoffPrefix()}${inputs.length} ${batches}; read every batch and its remaining pages):\n${inputs.map(focusReadCommand).join('\n')}`
}
