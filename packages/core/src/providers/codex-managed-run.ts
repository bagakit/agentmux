import { mintObjectId } from '../object-id.js'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { JSONRPCErrorException } from 'json-rpc-2.0'
import { CODEX_NATIVE_TOKEN_ENV, CODEX_ACTOR_ID_ENV, CODEX_ACTOR_LIFECYCLE_ENV, joinCodexNativeFrontend, openCodexFrontendControl } from './codex-managed-frontend.js'
import type { AgentTerminalFrontendObservation, AgentTerminalInitialization } from '../agent-terminal-frontend.js'
import { resolve } from 'node:path'
import { nativeProcessBirth, nativeProcessTcpListeners } from '../agent-native-process.js'
import { codexManagedThreadParams, isCodexLoadedThread, type CodexManagedRunPlan } from '@agentmux/providers/codex/input-protocol'
import { connectCodexNativeActor } from '@agentmux/providers/codex/native-rpc'
import { reportDecodeTiming } from '../decode-timing.js'
import { codexDiagnosticStream, codexTimingOptions, codexTimingStream, formatCodexManagedDiagnostic } from '@agentmux/providers/codex/managed-diagnostics'
import { createCodexConfigurationSource, codexConfigurationText } from './codex-configuration-source.js'

export { CODEX_NATIVE_TOKEN_ENV } from './codex-managed-frontend.js'
const INITIALIZATION_OBSERVATION_MS = 8_000
const PREFLIGHT_RETRY_INITIAL_MS = 2_000
const PREFLIGHT_RETRY_MAX_MS = 30_000
class ManagedNativeLaunchError extends Error {}
const diagnosticCredentials = (): string[] => [process.env[CODEX_NATIVE_TOKEN_ENV], process.env.AGENTMUX_HOOK_TOKEN,
  process.env.AGENTMUX_AGENT_CAPABILITY].filter((value): value is string => Boolean(value))

/** Child lifecycle, exact native resume preparation and TTY inheritance; Core/ctxmux own the Run. */
export async function runCodexManaged(plan: CodexManagedRunPlan): Promise<number> {
  const token = process.env[CODEX_NATIVE_TOKEN_ENV]
  const actorId = process.env[CODEX_ACTOR_ID_ENV], lifecycleOperationId = process.env[CODEX_ACTOR_LIFECYCLE_ENV]
  if (!token || !actorId || !lifecycleOperationId) throw new ManagedNativeLaunchError('The original native actor launch credential is missing.')
  const options = plan.resume ?? plan.create
  const workspacePath = resolve(options.cwd ?? process.cwd())
  const timing = plan.timing ? codexTimingOptions(plan.serverConfig, process.env) : undefined
  const server = spawn(plan.command, [...plan.serverConfig, 'app-server', '--listen', 'ws://127.0.0.1:0',
    '--ws-auth', 'capability-token', '--ws-token-sha256', createHash('sha256').update(token).digest('hex')],
  { cwd: process.cwd(), env: timing?.env ?? process.env, detached: false, stdio: ['ignore', 'ignore', 'pipe'] })
  // Own the exit listener before the first await; signal exits leave exitCode null.
  let backendEnded = false
  const backendExit = new Promise<{ code: number; error?: Error }>(resolve => {
    server.once('error', error => { backendEnded = true; resolve({ code: 1, error }) })
    server.once('exit', (code, signal) => { backendEnded = true; resolve({ code: code ?? (signal ? 1 : 0) }) })
  })
  let tui: ReturnType<typeof spawn> | undefined
  let nativeConnection: Awaited<ReturnType<typeof connectCodexNativeActor>> | undefined
  const lifetime = new AbortController()
  let initialization: AgentTerminalInitialization = { lifecycleOperationId, phase: 'preparing',
    native: { state: plan.resume ? 'unknown' : 'not-created' } }
  let initializationPending: Promise<void> | undefined, nativeRequested = false, nativeSessionId: string | undefined
  let nativeRuntimeSessionId: string | undefined, initialFrontendPending: Promise<void> | undefined
  let initialFrontendDispatched = false, initialFrontendWake = false
  let initializationBlocker: AgentTerminalInitialization['blocker']
  let initializationStep: NonNullable<AgentTerminalInitialization['failure']>['step'] = 'connection'
  // Strip timing before startup diagnostics reach the PTY. The same backend
  // stays observed after startup, including while its TUI is detached.
  const capture = timing ? codexTimingStream(reportDecodeTiming) : undefined
  const diagnostics = capture ? server.stderr?.pipe(capture) : server.stderr
  const preparationDiagnostics = codexDiagnosticStream(diagnosticCredentials())
  const preparationDiagnosticsEnded = new Promise<void>(done => preparationDiagnostics.once('end', done))
  diagnostics?.pipe(preparationDiagnostics).pipe(process.stderr, { end: false })
  server.stderr?.once('close', () => (capture ?? preparationDiagnostics).end())
  if (!diagnostics) preparationDiagnostics.end()
  let frontend: AgentTerminalFrontendObservation = { frontendId: mintObjectId(), state: 'starting', backendState: 'running', source: 'managed-process', observedAt: Date.now() }
  let control: Awaited<ReturnType<typeof openCodexFrontendControl>> | undefined
  const configuration = createCodexConfigurationSource({ actorId, lifecycleOperationId,
    publish: value => control?.publishConfiguration(value),
    read: async () => {
      const connection = nativeConnection, expectedId = nativeSessionId, runtime = nativeRuntimeSessionId
      if (!expectedId || !runtime || !connection?.isConnected()) throw new ManagedNativeLaunchError('The original subscribed native configuration source is unavailable.')
      const loaded = await connection.request('thread/read', { threadId: expectedId, includeTurns: false })
      if (connection !== nativeConnection || expectedId !== nativeSessionId || runtime !== nativeRuntimeSessionId ||
          !isCodexLoadedThread(loaded, expectedId) || loaded.thread.sessionId !== runtime ||
          !codexConfigurationText(loaded.thread.model) || !codexConfigurationText(loaded.thread.modelProvider)) throw new ManagedNativeLaunchError('The original loaded configuration identity is unconfirmed.')
      return { nativeSessionId: expectedId, nativeRuntimeSessionId: runtime, model: loaded.thread.model, modelProvider: loaded.thread.modelProvider }
    }
  })
  const publish = (value: AgentTerminalFrontendObservation): void => { frontend = { ...value, initialization }; control?.publish(frontend) }
  const setInitialization = (value: AgentTerminalInitialization): void => {
    if (stopping || backendEnded) return
    initialization = value; publish({ ...frontend, observedAt: Date.now() })
  }
  const failure = (error: unknown): NonNullable<AgentTerminalInitialization['failure']> => {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    let message = error instanceof Error ? error.message : String(error)
    for (const credential of diagnosticCredentials()) message = message.split(credential).join('[redacted]')
    return { step: initializationStep, ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}), message: message.slice(-4096) || 'Native initialization is unconfirmed.' }
  }
  let stopping = false
  const stop = (): void => {
    if (stopping) return
    stopping = true
    lifetime.abort()
    publish({ ...frontend, backendState: 'stopping', observedAt: Date.now() })
    tui?.kill('SIGTERM'); server.kill('SIGTERM')
  }
  const spawnTui = async (endpoint: string, args: string[], frontendId: string = mintObjectId()): Promise<AgentTerminalFrontendObservation> => {
    publish({ frontendId, state: 'starting', backendState: 'running', source: 'managed-process', observedAt: Date.now() })
    const child = spawn(plan.command, ['--remote', endpoint, '--remote-auth-token-env', CODEX_NATIVE_TOKEN_ENV, '--cd', workspacePath, ...args],
      { cwd: process.cwd(), env: process.env, detached: false, stdio: ['inherit', 'inherit', 'pipe'] })
    // Diagnostics explain this exact child generation; exit facts alone control its lifecycle.
    // Keep the complete original bytes in the Run's PTY, with stream backpressure, while
    // retaining only a small tail for the existing public frontend message contract.
    let diagnosticBytes = Buffer.alloc(0)
    child.stderr?.on('data', (bytes: Buffer) => {
      diagnosticBytes = Buffer.concat([diagnosticBytes, bytes]).subarray(-16_384)
    })
    child.stderr?.pipe(process.stderr, { end: false })
    const diagnostic = (): { message?: string } => {
      const message = stripVTControlCharacters(diagnosticBytes.toString('utf8')).trim().slice(-4096)
      return message ? { message } : {}
    }
    tui = child
    child.once('exit', (code, signal) => {
      if (tui !== child) return
      tui = undefined
      publish({ frontendId, state: 'detached', backendState: stopping ? 'stopping' : 'running', source: 'managed-process', observedAt: Date.now(),
        ...(code === null ? {} : { exitCode: code }), ...(signal ? { exitSignal: signal } : {}), ...diagnostic() })
    })
    child.once('close', () => {
      // exit may precede the last pipe bytes. Never amend a newer frontend with this tail.
      if (frontend.frontendId === frontendId && frontend.state === 'detached' && diagnosticBytes.length > 0) {
        publish({ ...frontend, ...diagnostic(), observedAt: Date.now() })
      }
    })
    await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', error => {
      if (tui === child) { tui = undefined; publish({ frontendId, state: 'detached', backendState: 'running', source: 'managed-process', observedAt: Date.now(), message: error.message }) }
      reject(error)
    }) })
    publish({ frontendId, state: 'attached', backendState: 'running', source: 'managed-process', observedAt: Date.now() })
    return { ...frontend }
  }
  process.on('SIGTERM', stop); process.on('SIGINT', stop)
  try {
    const retainListener = (candidate: { processId: number; endpoint: string }) => {
      // Only the directly spawned child has continuous lifecycle evidence before
      // the first kernel receipt. A launcher descendant's PID alone is insufficient.
      let witness: Promise<string | undefined> | undefined
      const readBirth = () => witness ??= nativeProcessBirth(candidate.processId, lifetime.signal).catch(() => {
        if (candidate.processId === server.pid) witness = undefined
        return undefined
      })
      // Start alongside native initialization. Share in-flight reads and pin the
      // first success. A miss is retried only on demand, never by a timer.
      void readBirth()
      return { ...candidate, readBirth }
    }
    let backendListener: ReturnType<typeof retainListener> | undefined
    const live = (): boolean => !stopping && !backendEnded
    const exact = (expectedId: string): boolean => frontend.frontendId === expectedId
    const detached = (expectedId: string): boolean => exact(expectedId) && frontend.state === 'detached'
    const locateEndpoint = async (): Promise<string> => {
      if (backendListener) return backendListener.endpoint
      // Observation has its own deadline. Only the original backend's lifetime
      // bounds discovery. No session or input request has been issued here.
      for (let pause = 60; live(); pause = Math.min(pause * 2, PREFLIGHT_RETRY_INITIAL_MS)) {
        const listeners = await nativeProcessTcpListeners(process.pid, lifetime.signal).catch(() => [])
        // Prefer the child launched for app-server. The CLI may also use a launcher
        // shim, in which case only one original group listener is admissible at bootstrap.
        const direct = listeners.filter(listener => listener.processId === server.pid)
        const candidates = direct.length ? direct : listeners
        if (candidates.length > 1) throw new ManagedNativeLaunchError('The original native actor listener is ambiguous.')
        if (candidates[0]) {
          const candidate = candidates[0]
          if (!live() || server.exitCode !== null || server.signalCode !== null) throw new ManagedNativeLaunchError('The original backend ended.')
          backendListener = retainListener(candidate)
          return candidate.endpoint
        }
        await delay(pause, undefined, { signal: lifetime.signal })
      }
      throw new ManagedNativeLaunchError('The original backend ended.')
    }
    const continueInitialFrontend = (): Promise<void> => {
      if (!live() || initialFrontendDispatched || !nativeSessionId || !nativeRuntimeSessionId) return Promise.resolve()
      if (initialFrontendPending) { initialFrontendWake = true; return initialFrontendPending }
      const target = { sessionId: nativeSessionId, runtimeSessionId: nativeRuntimeSessionId }, frontendId = frontend.frontendId
      const assertCurrent = (): void => {
        if (!live() || initialFrontendDispatched || nativeSessionId !== target.sessionId ||
            nativeRuntimeSessionId !== target.runtimeSessionId || frontend.frontendId !== frontendId) throw new ManagedNativeLaunchError(
          'The original startup frontend or native object changed. No frontend was dispatched.')
      }
      const pending = (async () => {
        try {
          publish({ ...frontend, state: 'starting', observedAt: Date.now(),
            message: 'The original native conversation is ready for input. Its terminal join is still being confirmed.' })
          // Retain one original join across observation deadlines. Native input stays
          // independent and may create the source this exact frontend needs.
          if (!nativeConnection?.isConnected()) {
            nativeConnection?.dispose()
            nativeConnection = await connectInitialization(await locateEndpoint())
          }
          const connection = nativeConnection
          await joinCodexNativeFrontend({ request: (method, params) => connection.request(method, params, { retainPending: true }) }, target, assertCurrent)
          assertCurrent()
          setInitialization({ lifecycleOperationId, phase: 'ready', native: { state: 'confirmed', sessionId: target.sessionId } })
          const address = await locateEndpoint()
          assertCurrent(); initialFrontendDispatched = true
          await spawnTui(address, ['resume', target.sessionId, ...plan.frontendArgs], frontendId)
        } catch (error) {
          if (!live() || initialFrontendDispatched) return
          initializationStep = 'frontend'
          setInitialization({ lifecycleOperationId, phase: 'ready', native: { state: 'confirmed', sessionId: target.sessionId }, failure: failure(error) })
          publish({ ...frontend, observedAt: Date.now(), message: 'The original terminal join is unconfirmed. Native input remains available; native turn progress or Check startup continues this same setup.' })
        }
      })()
      initialFrontendPending = pending
      void pending.finally(() => {
        if (initialFrontendPending !== pending) return
        initialFrontendPending = undefined
        if (initialFrontendWake) { initialFrontendWake = false; void continueInitialFrontend() }
      })
      return pending
    }
    const observeNativeProgress = (method: string, params: Record<string, unknown>): void => {
      if (method === 'thread/settings/updated' && params.threadId === nativeSessionId) {
        // Native notifications have no revision. A delayed payload cannot overwrite a later read.
        configuration.invalidate()
      }
      // Native turn notifications only wake the original join. They never attest
      // that a record exists or that a TUI attached, and join's own notifications
      // cannot feed a polling loop.
      if (params.threadId === nativeSessionId && ['turn/started', 'turn/completed'].includes(method)) void continueInitialFrontend()
    }
    let optOutNotificationMethods = plan.optOutNotificationMethods
    const connectInitialization = async (address: string) => {
      const connect = () => connectCodexNativeActor(address, token, lifetime.signal, 'agentmux_managed_initialization',
        { retainPendingInitialization: true, onNotification: observeNativeProgress, onUnavailable: () => configuration.unavailable(),
          ...(optOutNotificationMethods ? { optOutNotificationMethods } : {}) })
      try { return await connect() } catch (error) {
        // A launcher can change after discovery. Only a rejected initialize may
        // retry without the optional filter, before any thread or input request.
        if (!optOutNotificationMethods || !(error instanceof JSONRPCErrorException) ||
            ![-32600, -32602].includes(error.code) || !live()) throw error
        optOutNotificationMethods = undefined
        return await connect()
      }
    }
    const beginInitialization = (): Promise<void> => {
      if (initializationPending) return initializationPending
      if (nativeSessionId) return continueInitialFrontend()
      if (nativeRequested || !live()) return Promise.resolve()
      const pending = (async () => {
        try {
          initializationBlocker = undefined
          initializationStep = 'connection'
          setInitialization({ lifecycleOperationId, phase: 'preparing', native: { state: plan.resume ? 'unknown' : 'not-created' } })
          const address = await locateEndpoint()
          nativeConnection?.dispose()
          nativeConnection = await connectInitialization(address)
          // Read-only preflight may be retried before any native creation request exists.
          initializationStep = 'preflight'
          if (initialization.phase === 'unknown' && initialization.failure?.code === 'AGENT_NATIVE_INITIALIZATION_OBSERVATION_UNCONFIRMED') {
            setInitialization({ ...initialization, failure: { ...initialization.failure, step: initializationStep } })
          }
          const connection = nativeConnection
          let account
          for (let backoff = PREFLIGHT_RETRY_INITIAL_MS; ; backoff = Math.min(backoff * 2, PREFLIGHT_RETRY_MAX_MS)) {
            try {
              account = await connection.request('account/read', { refreshToken: false }, { retainPending: true })
              break
            } catch (error) {
              // A settled Codex internal error allows another read on the same actor.
              if (!(error instanceof JSONRPCErrorException) || error.code !== -32603 || !live() || !connection.isConnected()) throw error
              const diagnostic = failure(error)
              if (initialization.phase !== 'preparing' || initialization.failure?.code !== diagnostic.code ||
                initialization.failure?.message !== diagnostic.message) {
                setInitialization({ ...initialization, phase: 'preparing', failure: diagnostic })
              }
              // Keep a minimum delay and stagger independent actors during a shared outage.
              await delay(backoff * (0.5 + Math.random() * 0.5), undefined, { signal: lifetime.signal })
              if (!live()) return
            }
          }
          if (account?.requiresOpenaiAuth === true && account.account === null) initializationBlocker = {
            state: 'pending', reason: 'authentication', source: 'native-protocol', scope: 'prerequisite' }
          if (typeof account?.requiresOpenaiAuth !== 'boolean' || account.requiresOpenaiAuth && !account.account) {
            throw new ManagedNativeLaunchError('The native account preflight did not confirm its required authentication.')
          }
          if (!live()) return
          const expected = codexManagedThreadParams(plan, workspacePath, timing?.config)
          nativeRequested = true
          initializationStep = 'native-session'
          setInitialization({ lifecycleOperationId, phase: 'creating', native: { state: 'unknown' } })
          // This one native request is retained even after an observer times out.
          // There is no thread/start idempotency key; retrying a reader cannot repeat it.
          const prepared = await nativeConnection.request(plan.resume ? 'thread/resume' : 'thread/start',
            expected, { retainPending: true }).catch(error => {
            // A settled resume rejection may follow loading the original thread.
            // Continuing this exact resume rejoins that backend's object; it does
            // not prove not-applied. Creation and uncertain transport stay latched.
            if (plan.resume && error instanceof JSONRPCErrorException && [-32600, -32602].includes(error.code)) nativeRequested = false
            throw error
          })
          if (!live()) return
          const id = prepared?.thread?.id
          const sandboxType = expected.sandbox === 'read-only' ? 'readOnly' : expected.sandbox === 'workspace-write' ? 'workspaceWrite' : 'dangerFullAccess'
          if (typeof id !== 'string' || !id || plan.resume && id !== plan.resume.threadId ||
            prepared.thread.canAcceptDirectInput !== true || typeof prepared.thread.sessionId !== 'string' || !prepared.thread.sessionId ||
              plan.historyMode !== undefined && prepared.thread.historyMode !== plan.historyMode ||
            expected.approvalPolicy !== undefined && prepared.approvalPolicy !== expected.approvalPolicy ||
            expected.sandbox !== undefined && prepared.sandbox?.type !== sandboxType ||
            expected.model !== undefined && prepared.model !== expected.model || prepared.cwd !== expected.cwd) {
            throw new ManagedNativeLaunchError('The original native bootstrap did not confirm its exact object and effective configuration.')
          }
          nativeSessionId = id
          nativeRuntimeSessionId = prepared.thread.sessionId
          setInitialization({ lifecycleOperationId, phase: 'ready', native: { state: 'confirmed', sessionId: id } })
          // Keep the original native connection alive and never let the TUI carry input.
          capture?.finishPreparation()
          diagnostics?.unpipe(preparationDiagnostics); preparationDiagnostics.end(); diagnostics?.resume()
          initializationStep = 'frontend'
          await continueInitialFrontend()
        } catch (error) {
          if (!live()) return
          if (!nativeRequested) { nativeConnection?.dispose(); nativeConnection = undefined }
          setInitialization({ lifecycleOperationId, phase: nativeSessionId ? 'ready' : nativeRequested ? 'unknown' : 'failed',
            native: nativeSessionId ? { state: 'confirmed', sessionId: nativeSessionId } : { state: nativeRequested || plan.resume ? 'unknown' : 'not-created' },
            failure: failure(error), ...(initializationBlocker ? { blocker: initializationBlocker } : {}) })
        }
      })()
      initializationPending = pending
      void pending.finally(() => { if (initializationPending === pending) initializationPending = undefined })
      return pending
    }
    const observeInitialization = async (): Promise<AgentTerminalFrontendObservation> => {
      const pending = beginInitialization()
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([pending, new Promise<void>(resolve => { timer = setTimeout(() => {
          if (live() && initialization.phase !== 'ready' && !initialization.failure) {
            setInitialization({ ...initialization, phase: 'unknown', failure: { step: initializationStep,
              code: 'AGENT_NATIVE_INITIALIZATION_OBSERVATION_UNCONFIRMED',
              message: 'The original initialization response is unconfirmed. Its result remains observed; no native request or input was repeated.' } })
          }
          resolve()
        }, INITIALIZATION_OBSERVATION_MS) })])
      } finally { if (timer) clearTimeout(timer) }
      return { ...frontend }
    }
    type Operation = { request: string; result: Promise<AgentTerminalFrontendObservation>; applied: boolean; failed: boolean }
    const operations = new Map<string, Operation>()
    control = await openCodexFrontendControl(token, { actorId, lifecycleOperationId, processId: process.pid }, {
      listener: async () => {
        const listener = backendListener
        if (!listener || !live()) return
        const birth = await listener.readBirth()
        if (birth && live()) return { processId: listener.processId, endpoint: listener.endpoint, birth, steer: plan.steer }
      },
      current: () => ({ ...frontend, initialization }),
      configuration: expectedId => {
        if (expectedId !== nativeSessionId) throw new ManagedNativeLaunchError('The original initialized configuration target is unconfirmed.')
        return configuration.read()
      },
      reconnect: request => {
        const key = JSON.stringify(request), previous = operations.get(request.operationId)
        if (previous && previous.request !== key) throw new ManagedNativeLaunchError('The original frontend operation has another immutable target.')
        if (request.target.kind === 'initialization') {
          if (request.target.lifecycleOperationId !== lifecycleOperationId) throw new ManagedNativeLaunchError('The original initialization belongs to another lifecycle.')
          if (!previous && !exact(request.expectedFrontendId)) throw new ManagedNativeLaunchError('The original frontend generation changed. Re-read this Session before reconnecting.')
          // Join an outstanding request, or continue preflight / a settled rejected
          // exact resume. Unknown creation and late results keep the original latch.
          const result = observeInitialization()
          operations.set(request.operationId, { request: key, result, applied: nativeRequested, failed: false })
          return result
        }
        if (previous && (previous.applied || !previous.failed)) return previous.result
        const operation: Operation = { request: key, result: Promise.resolve(frontend), applied: false, failed: false }
        const target = request.target
        operation.result = (async () => {
          if (!live() || frontend.backendState !== 'running') throw new ManagedNativeLaunchError('The original backend is stopping or ended. Its Session is preserved.')
          if (!detached(request.expectedFrontendId)) throw new ManagedNativeLaunchError('The original frontend generation changed. Re-read this Session before reconnecting.')
          if (!nativeSessionId || target.nativeSessionId !== nativeSessionId) throw new ManagedNativeLaunchError('The original initialized native target is unconfirmed. No replacement was started.')
          const connection = await connectCodexNativeActor(await locateEndpoint(), token, lifetime.signal, 'agentmux_frontend_reconnect')
          try {
            const value = await connection.request('thread/read', { threadId: target.nativeSessionId, includeTurns: false })
            if (value?.thread?.id !== target.nativeSessionId || value.thread.canAcceptDirectInput !== true) throw new ManagedNativeLaunchError('The original loaded native thread is unconfirmed. No replacement was started.')
            if (!live() || !detached(request.expectedFrontendId)) throw new ManagedNativeLaunchError('The original frontend or backend changed before reconnect.')
            operation.applied = true
            return await spawnTui(await locateEndpoint(), ['resume', target.nativeSessionId, ...plan.frontendArgs])
          } finally { connection.dispose() }
        })().catch(error => { operation.failed = true; throw error })
        operations.set(request.operationId, operation)
        return operation.result
      }
    })
    void observeInitialization()
    // Bootstrap and frontend failures do not end this original, still healthy backend.
    const ended = await backendExit
    if (ended.error) throw ended.error
    return ended.code
  } finally {
    nativeConnection?.dispose(); stop(); await control?.close()
    await preparationDiagnosticsEnded
    process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await runCodexManaged(JSON.parse(process.argv[2]!) as CodexManagedRunPlan) }
  catch (error) {
    const diagnostic = error instanceof ManagedNativeLaunchError ? error : new Error('AgentMux could not prepare the original native actor launch.', { cause: error })
    process.stderr.write(formatCodexManagedDiagnostic(diagnostic, diagnosticCredentials()) + '\n'); process.exitCode = 1
  }
}
