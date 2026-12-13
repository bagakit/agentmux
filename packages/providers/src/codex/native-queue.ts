import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { JSONRPCClient, JSONRPCErrorException } from 'json-rpc-2.0'
import type { createAppServerNativeSession } from '../app-server/native-session.js'
import { codexStateFile } from './native-catalog.js'
import { codexMainNativeRecord } from './native-record-role.js'

type FileObject = { path: string; device: bigint; inode: bigint }
type NativeProcessFile = FileObject & { processId: number; access?: string }
type QueueContext = { command?: string; signal: AbortSignal; processId: number; workspacePath: string;
  nativeHandle?: Readonly<{ kind: string; providerId?: string; sessionId: string; transcriptPath?: string }> }
type QueueTarget = { providerId: string; nativeSessionId: string; idleOnly?: boolean; expectedTurnId?: string }
type FrozenPlan = { kind: string; protocolId: string; sourceId: string; threadId: string; actorId: string;
  operation?: string; clientCorrelation?: string; expectedTurnId?: string }

export function createCodexDurableQueueInput<ControlFailure>({ AgentMuxError, nativeProcessBirth, nativeProcessExecutable, queueClientPath,
  nativeProcessFiles, nativeInputSourceId, locateAppServerNativeSession, queueSourceUnconfirmed }: {
  AgentMuxError: new (message: string, code: string, detail?: string, controlFailure?: ControlFailure, logId?: string) =>
    Error & { code: string; detail?: string | undefined; controlFailure?: ControlFailure | undefined; logId?: string | undefined }
  queueSourceUnconfirmed(message: string, code: string): Error
  nativeProcessBirth(processId: number, signal: AbortSignal): Promise<string>
  nativeProcessExecutable(processId: number, signal: AbortSignal): Promise<FileObject | { unavailable: Error }>
  queueClientPath?(command: string): Promise<string>
  nativeProcessFiles(processId: number, signal: AbortSignal, scope: 'process'): Promise<NativeProcessFile[]>
  nativeInputSourceId(target: { providerId: string; nativeSessionId: string }): string
  locateAppServerNativeSession: ReturnType<typeof createAppServerNativeSession>['locateAppServerNativeSession']
}) {
  // Frozen claims retain this original wire identity. Qualification comes from the
  // original process/store and native protocol, not the executable's version label.
  const PROTOCOL = 'codex-durable-queue-0.163'
  const unavailable = () => new AgentMuxError('The original native queue source is unconfirmed. The message, Agent and ordinary terminal input remain available.', 'AGENT_NATIVE_INPUT_UNAVAILABLE')
  const sourceUnconfirmed = () => {
    const error = unavailable()
    return queueSourceUnconfirmed(error.message, error.code)
  }
  const identity = (file: FileObject) => [file.path, String(file.device), String(file.inode)]
  const sameFile = (a: FileObject, b: FileObject) => a.device === b.device && a.inode === b.inode

  async function closeFailedPreparation(dispose: () => Promise<void>, error: unknown): Promise<never> {
    try { await dispose() } catch (cleanup) {
      const original = error instanceof AgentMuxError ? error : unavailable()
      const failure = new AgentMuxError(original.message + ' Native queue helper cleanup is also unconfirmed.', original.code,
        original.detail, original.controlFailure, original.logId)
      Object.defineProperty(failure, 'cause', { value: error })
      Object.defineProperty(failure, 'cleanup', { value: [cleanup] })
      throw failure
    }
    throw error
  }

  async function fileObject(path: string): Promise<FileObject> {
    const input = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await input.stat({ bigint: true })
      if (!stat.isFile()) throw unavailable()
      return { path, device: stat.dev, inode: stat.ino }
    }
    finally { await input.close() }
  }

  async function assertFile(file: FileObject): Promise<void> {
    if (!sameFile(await fileObject(file.path), file)) throw unavailable()
  }

  async function stores(files: NativeProcessFile[], source: 'owner' | 'helper'): Promise<{ queue: NativeProcessFile; state: FileObject }> {
    const exact = (name: string) => {
      const candidates = files.filter(file => basename(file.path) === name && (file.access === 'w' || file.access === 'u'))
      const unique = [...new Map(candidates.map(file => [JSON.stringify(identity(file)), file])).values()]
      if (unique.length === 0 && source === 'owner') throw sourceUnconfirmed()
      if (unique.length !== 1) throw unavailable()
      return unique[0]!
    }
    // These names belong to the qualified native storage protocol, not to an Executor.
    const queue = exact('queue_1.sqlite')
    // The writable queue binds the original store. Metadata uses a separate native
    // connection pool: its descriptor need not stay resident or writable. Bind the
    // existing same-root file instead, retaining any contradictory OS observation.
    const state = await fileObject(join(dirname(queue.path), codexStateFile))
    if (files.some(file => file.path === state.path && !sameFile(file, state))) throw unavailable()
    return { queue, state }
  }

  // The writer's mapped file and the executable available for a new queue client
  // have separate lifetimes. An upgrade may unlink the former or reuse its path.
  async function queueClient(owner: number, context: QueueContext): Promise<FileObject> {
    const mapped = await nativeProcessExecutable(owner, context.signal)
    if (!('unavailable' in mapped)) {
      try {
        if (sameFile(await fileObject(mapped.path), mapped)) return mapped
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ELOOP') throw error
      }
    }
    context.signal.throwIfAborted()
    const gap = 'unavailable' in mapped ? mapped.unavailable : sourceUnconfirmed()
    if (context.command !== 'codex' || !queueClientPath || !context.nativeHandle?.transcriptPath) throw gap
    try { return await fileObject(await queueClientPath(context.command)) }
    catch { throw gap }
  }

  /** This private helper exposes only queue preparation and admission. It cannot load a
   * thread, start/steer a turn, edit trust or replace the original model writer. */
  async function openQueueHelper(command: string, storage: string, workspacePath: string, signal: AbortSignal) {
    const home = await mkdtemp(join(tmpdir(), 'agentmux-native-queue-'))
    const child = spawn(command, ['-c', `sqlite_home=${JSON.stringify(storage)}`, 'app-server', '--stdio'], {
      cwd: workspacePath, env: { ...process.env, CODEX_HOME: home }, detached: true, stdio: ['pipe', 'pipe', 'pipe']
    })
    let failed: unknown, carry = '', bytes = 0, closed = false
    const client = new JSONRPCClient(message => new Promise<void>((resolve, reject) => {
      child.stdin.write(JSON.stringify(message) + '\n', error => error ? reject(error) : resolve())
    }))
    const fail = (error: unknown) => { failed ??= error; client.rejectAllPendingRequests('Original native queue transport unavailable.') }
    const ended = new Promise<void>(resolve => child.once('close', () => { closed = true; fail(unavailable()); resolve() }))
    child.on('error', fail); child.stdin.on('error', fail)
    const budget = (chunk: Buffer) => { bytes += chunk.length; if (bytes > 4 * 1024 * 1024) fail(unavailable()); return failed === undefined }
    child.stderr.on('data', budget)
    const decoder = new TextDecoder('utf-8', { fatal: true })
    child.stdout.on('data', (chunk: Buffer) => {
      if (!budget(chunk)) return
      try {
        carry += decoder.decode(chunk, { stream: true })
        for (let newline; (newline = carry.indexOf('\n')) >= 0;) {
          const line = carry.slice(0, newline); carry = carry.slice(newline + 1)
          if (!line.trim()) continue
          const message = JSON.parse(line)
          if (!message || typeof message !== 'object' || Array.isArray(message)) throw unavailable()
          if (Object.hasOwn(message, 'id')) {
            if (Object.hasOwn(message, 'method')) throw unavailable()
            client.receive(message)
          }
        }
      } catch (error) { fail(error) }
    })
    const abort = () => fail(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    const request = async (method: 'initialize' | 'thread/read' | 'thread/queue/list' | 'thread/queue/add', params: Record<string, unknown>): Promise<any> => {
      signal.throwIfAborted()
      if (failed !== undefined || !['initialize', 'thread/read', 'thread/queue/list', 'thread/queue/add'].includes(method)) throw unavailable()
      return await client.timeout(10_000).request(method, params)
    }
    const dispose = async (): Promise<void> => {
      signal.removeEventListener('abort', abort); client.rejectAllPendingRequests('Original native queue helper disposed.')
      child.stdin.end()
      const wait = async (ms: number) => { if (closed) return; let timer: NodeJS.Timeout | undefined
        await Promise.race([ended, new Promise<void>(resolve => { timer = setTimeout(resolve, ms) })]); clearTimeout(timer) }
      const stop = (value: NodeJS.Signals) => { if (!child.pid) return
        try { process.kill(-child.pid, value) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error } }
      await wait(1_000)
      if (!closed) { stop('SIGTERM'); await wait(1_000) }
      if (!closed) { stop('SIGKILL'); await wait(1_000) }
      if (!closed) throw unavailable()
      stop('SIGKILL'); await rm(home, { recursive: true })
    }
    try {
      await request('initialize', { clientInfo: { name: 'agentmux_native_queue', version: '1' }, capabilities: { experimentalApi: true } })
      client.notify('initialized', {}, undefined)
      if (!child.pid) throw unavailable()
      return { processId: child.pid, request, dispose }
    } catch (error) { return await closeFailedPreparation(dispose, error) }
  }

  /** Codex's durable QueueStore is consumed by its original loaded thread, including
   * embedded TUIs. Its native external-change watcher dispatches only while idle.
   * No launcher syntax, private managed-actor credential or second message ledger. */
  return async function prepareCodexDurableQueueInput(context: QueueContext, target: QueueTarget) {
    if (target.providerId !== 'codex' || target.idleOnly !== true || target.expectedTurnId !== undefined) throw unavailable()
    if (context.nativeHandle && (context.nativeHandle.kind !== 'provider' || context.nativeHandle.providerId !== target.providerId ||
        context.nativeHandle.sessionId !== target.nativeSessionId)) throw unavailable()
    const { signal, processId } = context
    const rootBirth = await nativeProcessBirth(processId, signal)
    const original = await locateAppServerNativeSession(context, codexMainNativeRecord, 'run-group', { id: target.nativeSessionId,
      ...(context.nativeHandle?.kind === 'provider' && context.nativeHandle.transcriptPath ? { path: context.nativeHandle.transcriptPath } : {}) })
    if (!original) throw sourceUnconfirmed()
    if (original.id !== target.nativeSessionId || context.nativeHandle?.transcriptPath !== undefined &&
        context.nativeHandle.transcriptPath !== original.file.path) throw unavailable()
    const owner = original.file.processId, ownerBirth = await nativeProcessBirth(owner, signal)
    const ownerStores = async () => stores(await nativeProcessFiles(owner, signal, 'process'), 'owner')
    const storage = await ownerStores()
    await assertFile(storage.queue); await assertFile(storage.state)
    const executable = await queueClient(owner, context)
    signal.throwIfAborted()
    const helper = await openQueueHelper(executable.path, dirname(storage.queue.path), context.workspacePath, signal)
    try {
      const helperBirth = await nativeProcessBirth(helper.processId, signal)
      const assertStorage = async (): Promise<void> => {
        const sourceStores = await ownerStores()
        const helperStores = await stores(await nativeProcessFiles(helper.processId, signal, 'process'), 'helper')
        if (!sameFile(sourceStores.queue, storage.queue) || !sameFile(sourceStores.state, storage.state) ||
            !sameFile(helperStores.queue, storage.queue) || !sameFile(helperStores.state, storage.state)) throw unavailable()
        await assertFile(storage.queue); await assertFile(storage.state)
      }
      const assertCurrent = async (): Promise<void> => {
        signal.throwIfAborted()
        if (await nativeProcessBirth(processId, signal) !== rootBirth || await nativeProcessBirth(owner, signal) !== ownerBirth ||
            await nativeProcessBirth(helper.processId, signal) !== helperBirth) throw unavailable()
        const current = await locateAppServerNativeSession(context, codexMainNativeRecord, 'run-group', { id: original.id, path: original.file.path })
        if (!current) throw sourceUnconfirmed()
        if (current.id !== original.id || current.file.processId !== owner || !sameFile(current.file, original.file) || current.file.path !== original.file.path) throw unavailable()
        await assertStorage(); await assertFile(executable)
        const read = await helper.request('thread/read', { threadId: original.id, includeTurns: false }), thread = read?.thread
        // The helper reads this saved object without loading a second writer. Null
        // direct-input capability stays unknown; it never grants start or steer.
        if (thread?.id !== original.id || thread.path !== original.file.path || thread.ephemeral !== false ||
            thread.canAcceptDirectInput === false || !codexMainNativeRecord({ source: thread.source,
              ...(thread.threadSource === null ? {} : { thread_source: thread.threadSource }) })) throw unavailable()
        // This native read proves that the original store exposes the queue wire.
        // It grants no write acknowledgement: add still owns permission, dispatch
        // and the exact original correlation/body receipt below.
        const queue = await helper.request('thread/queue/list', { threadId: original.id, limit: 1 })
        if (!Array.isArray(queue?.data) || queue.nextCursor !== undefined && queue.nextCursor !== null && typeof queue.nextCursor !== 'string' ||
            queue.data.some((item: unknown) => !item || typeof item !== 'object' || Array.isArray(item) ||
              typeof (item as Record<string, unknown>).id !== 'string' || !(item as Record<string, unknown>).id ||
              (item as Record<string, unknown>).clientUserMessageId != null && typeof (item as Record<string, unknown>).clientUserMessageId !== 'string' ||
              !Array.isArray((item as Record<string, unknown>).input))) throw unavailable()
        await assertStorage()
      }
      await assertCurrent()
      const plan = { kind: 'native-rpc' as const, protocolId: PROTOCOL, sourceId: nativeInputSourceId(target), threadId: original.id,
        actorId: createHash('sha256').update(JSON.stringify([rootBirth, ownerBirth, identity(storage.queue), identity(storage.state)])).digest('hex'),
        operation: 'queue-idle' as const }
      return { plan, assertCurrent, dispose: helper.dispose,
        async send(prompt: string, frozen: FrozenPlan) {
          if (!frozen.clientCorrelation || !isDeepStrictEqual({ ...frozen, clientCorrelation: undefined }, { ...plan, clientCorrelation: undefined })) throw unavailable()
          await assertCurrent()
          const input = [{ type: 'text', text: prompt, text_elements: [] }]
          try {
            const receipt = await helper.request('thread/queue/add', { threadId: plan.threadId, input, clientUserMessageId: frozen.clientCorrelation })
            const item = receipt?.queuedSubmission
            if (typeof item?.id !== 'string' || !item.id || item.clientUserMessageId !== frozen.clientCorrelation || !isDeepStrictEqual(item.input, input)) throw unavailable()
            return { outcome: 'admitted' as const, queuedSubmissionId: item.id }
          } catch (error) {
            if (error instanceof JSONRPCErrorException && [-32600, -32602].includes(error.code)) return { outcome: 'not-applied' as const, errorCode: error.code }
            throw error
          }
        } }
    } catch (error) { return await closeFailedPreparation(helper.dispose, error) }
  }
}
