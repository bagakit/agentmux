import { createHash } from 'node:crypto'
import { link, mkdir, open, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { resolveProjectionMembership, type AgentMessageProjectionPort } from './agent-message-projection.js'
import { durableWriteFile } from './durable-write.js'
import { AgentMuxError } from './errors.js'
import { mintObjectId } from './object-id.js'
import { mountedTerminalDigest, parseMountedTerminalRecord, type MountedTerminalInput, type MountedTerminalProposal,
  type MountedTerminalRecord, type MountedTerminalRequest } from './mounted-terminal-contract.js'

type Reviewer = { runtimeId: string; requester?: MountedTerminalProposal['requester'] }
type Launch = (plan: MountedTerminalProposal, signal: AbortSignal) => Promise<{ operationId: string; runId: string }>

type Inspect = (plan: MountedTerminalProposal, signal: AbortSignal) => Promise<Awaited<ReturnType<Launch>> | undefined>

function conflict(): never {
  throw new AgentMuxError('Check the original Terminal request and decision before proceeding.', 'CONFIG_CONFLICT')
}
function mismatch(): never {
  throw new AgentMuxError('The mounted project, member or Runtime changed. Check the original target.', 'SPACE_TARGET_MISMATCH')
}

async function project(port: AgentMessageProjectionPort, request: MountedTerminalRequest, signal: AbortSignal) {
  const { regionId, expectedRuntimeId } = request
  const observed = await port.read({ kind: 'region', regionId }, signal)
  if (!observed || observed.fence.runtimeId !== expectedRuntimeId || observed.regions.length !== 1 ||
      observed.regions[0]?.displayRegionId !== regionId) mismatch()
  const { catalog } = await resolveProjectionMembership(port, 'region', observed, signal)
  const { hostId, fence, spaceId, zoneId, workspaceId, tabId } = observed
  const zones = catalog.zones.filter(z => z.zoneId === zoneId && z.workspaceId === workspaceId)
  const zone = zones[0]
  if (zones.length !== 1 || zone?.hostId !== 'local' || !zone.directoryPath) mismatch()
  const member = observed.regions[0]
  return { hostId, ownerInstanceId: fence.ownerInstanceId, spaceId, zoneId, workspaceId, workspacePath: zone.directoryPath,
    tabId, regionId: member.regionId, agentSessionId: member.agentSessionId, runId: member.runId }
}

async function syncDirectory(path: string) {
  const directory = await open(path, 'r')
  try { await directory.sync() } finally { await directory.close() }
}

// Publish a fully written record exactly once, including across concurrent Desktop owners.
async function reserve(path: string, record: MountedTerminalRecord) {
  const staging = path + '.' + mintObjectId()
  await durableWriteFile(staging, JSON.stringify(record))
  try {
    try { await link(staging, path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw error
    }
    await syncDirectory(dirname(path))
    return true
  } finally { await unlink(staging).catch(() => {}) }
}

async function read(path: string, operationId: string) {
  let content: string
  try { content = await readFile(path, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  return parseMountedTerminalRecord(JSON.parse(content), { operationId })
}

/** A local decision covers one fixed program in one new project Terminal.
 * The request is immutable. Only the decision winner may replace its executing receipt. */
export class MountedTerminalOwner {
  constructor(private readonly directory: string, private readonly launch: Launch, private readonly inspect: Inspect) {}

  async handle(port: AgentMessageProjectionPort, input: MountedTerminalInput, actor: Reviewer,
    assertCurrent: () => Promise<void>, signal = new AbortController().signal): Promise<MountedTerminalRecord> {
    const { operationId } = input
    const { requester, runtimeId } = actor
    const path = join(this.directory, createHash('sha256').update(operationId).digest('hex'))
    const decision = path + '.decision'
    const denied = () => new AgentMuxError('Use the original requesting Run or the local user to check this request.', 'CONTROL_PERMISSION_DENIED')
    if (requester && (requester.runtimeId !== runtimeId || 'decision' in input) || !requester && 'program' in input) throw denied()
    let saved = await read(path, operationId)
    if (!saved && 'program' in input && requester) {
      if (runtimeId === input.expectedRuntimeId) mismatch()
      const plan = { request: input, requester, target: await project(port, input, signal),
        terminal: { tabId: mintObjectId(), regionId: mintObjectId(), createOperationId: mintObjectId() } }
      const pending = parseMountedTerminalRecord({ ...plan, requestDigest: mountedTerminalDigest(plan), state: 'pending' }, input)
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      await syncDirectory(dirname(this.directory))
      await assertCurrent()
      signal.throwIfAborted()
      saved = await reserve(path, pending) ? pending : await read(path, operationId)
    }
    if (!saved) throw new AgentMuxError('The original Terminal request is unknown. Check its exact operation ID.', 'TERMINAL_REQUEST_UNKNOWN')
    if (saved.requester.runtimeId !== runtimeId || requester && !isDeepStrictEqual(requester, saved.requester)) throw denied()
    if (saved.state !== 'pending' || 'program' in input && !isDeepStrictEqual(input, saved.request) ||
        'decision' in input && input.requestDigest !== saved.requestDigest) conflict()

    const prior = async () => {
      const result = await read(decision, operationId)
      if (result && (result.requestDigest !== saved.requestDigest || result.state === 'pending' ||
          'decision' in input && (result.state === 'rejected') !== (input.decision === 'reject'))) conflict()
      return result
    }
    const existing = await prior()
    if (existing || !('decision' in input)) {
      await assertCurrent()
      if (!('decision' in input) && !('program' in input) &&
          (existing?.state === 'executing' || existing?.state === 'unconfirmed')) {
        // A lost reply may conceal a confirmed placement. This port cannot start a Run.
        const receipt = await this.inspect(saved, signal).catch(() => undefined)
        await assertCurrent()
        if (receipt && receipt.operationId === saved.terminal.createOperationId) {
          const confirmed = parseMountedTerminalRecord({ ...saved, state: 'started', runId: receipt.runId,
            programReadiness: 'unknown' }, input)
          await durableWriteFile(decision, JSON.stringify(confirmed), { requireDirectorySync: true })
          return confirmed
        }
      }
      return existing ?? saved
    }
    const approve = input.decision === 'approve'
    if (approve && !isDeepStrictEqual(saved.target, await project(port, saved.request, signal))) mismatch()
    await assertCurrent()
    signal.throwIfAborted()
    const claim: MountedTerminalRecord = { ...saved, state: approve ? 'executing' : 'rejected' }
    if (!await reserve(decision, claim)) {
      const result = await prior()
      await assertCurrent()
      return result ?? conflict()
    }
    if (!approve) return claim
    let outcome: MountedTerminalRecord
    try {
      await assertCurrent()
      signal.throwIfAborted()
      const receipt = await this.launch(saved, signal)
      if (receipt.operationId !== saved.terminal.createOperationId) mismatch()
      outcome = parseMountedTerminalRecord({ ...saved, state: 'started', runId: receipt.runId, programReadiness: 'unknown' }, input)
    } catch (error) {
      const code = error instanceof AgentMuxError ? error.code : undefined
      outcome = { ...saved, state: 'unconfirmed', errorCode: code && /^[A-Z0-9_]{1,100}$/u.test(code) ? code : 'TERMINAL_LAUNCH_UNCONFIRMED' }
    }
    await durableWriteFile(decision, JSON.stringify(outcome), { requireDirectorySync: true })
    return outcome
  }
}
