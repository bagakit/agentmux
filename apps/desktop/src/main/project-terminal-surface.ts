import { AgentMuxError, readSpaceSnapshot, type AgentMuxRpcClient, type AgentMuxRuntimeSubject } from '@agentmux/core'
import { mintObjectId } from '@agentmux/core/object-id'
import { projectAgentMuxRuntimeSubjects } from '@agentmux/core/runtime'
import { parseTerminalAttachmentRequest } from '@agentmux/core/terminal-continuation'
import type { SessionSnapshot } from '../shared/contracts.js'
import type { ProjectTerminalMember } from '../shared/project-terminal.js'
import type { SpaceMountMemberEvent, SpaceMountMemberMethods, SpaceMountMemberSurface } from '../shared/space-mount.js'
import { projectDesktopReplay, projectDesktopRuntimeEvent } from './session-continuity-display.js'
import { projectTerminalClient, terminalMember } from './project-terminal.js'

type Controls = Pick<SpaceMountMemberMethods, 'read' | 'attach' | 'refreshAttachment' | 'detach' | 'replay' | 'resize' | 'write' | 'paste'>

/** An exact raw Run reader uses the same sender lease and Terminal view as Agent
 * members. It has no Agent privileges or observer-local Session identity. */
export async function openProjectTerminalSurface({ hostId, target }: ProjectTerminalMember,
  ports: { rpc: Pick<AgentMuxRpcClient, 'call' | 'subscribe'>; assertCurrent(): void; project(subject: AgentMuxRuntimeSubject): SessionSnapshot },
  emit: (event: SpaceMountMemberEvent) => void, signal: AbortSignal): Promise<SpaceMountMemberSurface & { start(): void }> {
  const snapshot = await readSpaceSnapshot(ports.rpc, target.reference, { signal })
  const { path, runId } = terminalMember(snapshot, target)!
  const client = await projectTerminalClient(ports.rpc, target.reference.runtimeId)
  const initial = { id: JSON.stringify(['space-terminal', target.reference.runtimeId, runId]),
    hostId: JSON.stringify(['space-terminal', hostId, target.reference.runtimeId]) }
  const run = { runId }, leases = new Set<string>()
  const check = () => { signal.throwIfAborted(); ports.assertCurrent() }
  const requireLease = (id: string) => {
    if (!leases.has(id)) throw new AgentMuxError('The Terminal reader is no longer attached. Reopen this Run.', 'INVALID_ATTACHMENT')
  }
  const project = (subject?: AgentMuxRuntimeSubject) => {
    check()
    if (subject?.kind !== 'terminal' || subject.run.runId !== runId || subject.workspacePath !== path || subject.run.kind !== 'terminal')
      throw new AgentMuxError('The original Shell could not be confirmed. Reopen its project to check the Run.', 'SPACE_MEMBER_TARGET_MISMATCH')
    return { ...ports.project({ ...subject, hostId: initial.hostId }), id: initial.id }
  }
  const read = async () => project(await client.runtimeSubject({ kind: 'terminal-run', runId }))
  const attach = async (afterByte: number, previous?: string | null, reading?: unknown) => {
    if (previous) requireLease(previous)
    const view = reading === undefined ? 'terminal' : parseTerminalAttachmentRequest(reading)
    if (reading !== undefined && typeof view === 'string') throw new AgentMuxError('Use a Terminal reading request.', 'INVALID_CONTROL_REQUEST')
    const attached = await client.attachTerminal(runId, afterByte, view)
    try {
      const session = project(projectAgentMuxRuntimeSubjects(initial.hostId, [attached.run], [])[0])
      const attachmentId = previous ?? mintObjectId()
      leases.add(attachmentId)
      return { attachmentId, session, currentSize: attached.run.cols === null || attached.run.rows === null ? null : { cols: attached.run.cols, rows: attached.run.rows },
        replay: projectDesktopReplay(attached.replay), gap: attached.gap, terminal: attached.terminal, resizeRevision: attached.resizeRevision }
    } catch (cause) {
      if (!leases.size) await client.releaseRunAttachment(run)
      throw cause
    }
  }
  const actions: { [M in keyof Controls]: (value: Controls[M]['input']) => Promise<Controls[M]['result']> } = {
    read,
    attach: value => attach(value.afterByte, undefined, value.reading),
    refreshAttachment: value => attach(value.afterByte, value.attachmentId),
    detach: async ({ attachmentId }) => {
      requireLease(attachmentId)
      leases.delete(attachmentId)
      if (!leases.size) await client.releaseRunAttachment(run)
    },
    replay: async ({ attachmentId, afterByte }) => {
      requireLease(attachmentId)
      const result = await client.readRunReplay(run, afterByte, 'raw')
      return { replay: projectDesktopReplay(result.replay), gap: result.gap }
    },
    resize: async ({ attachmentId, cols, rows }) => {
      requireLease(attachmentId)
      const size = await client.resizeTerminal(run, cols, rows)
      return { cols: size.cols, rows: size.rows }
    },
    write: async value => { await client.writeTerminalBytes(run, value.data, value.observation) },
    paste: async value => { await client.writeTerminalBytes(run, value.terminalData, value.observation) }
  }
  const listen = client.onEvent(event => {
    if (signal.aborted) return
    emit({ type: 'runtime', event: { type: 'core', hostId: initial.hostId, event: projectDesktopRuntimeEvent(event) } })
  }, { observeMessages: false })
  return {
    initial, start() {},
    async call(method, input, requestSignal) {
      check(); requestSignal?.throwIfAborted()
      if (!Object.hasOwn(actions, method)) throw new AgentMuxError('This view controls only its original Terminal.', 'CONTROL_PERMISSION_DENIED')
      return await actions[method as keyof Controls](input as never) as SpaceMountMemberMethods[typeof method]['result']
    },
    async dispose() { listen(); leases.clear(); await client.dispose() }
  }
}
