import { matchesArtifactPermissions } from './ctxmux-artifact-permissions.js'
import { nativeProcessEnvironment } from './agent-native-process.js'
import { decodePreparedRun } from './prepared-run.js'
import type { PreparedRun } from './prepared-run-contract.js'
import { mintObjectId } from './object-id.js'
import { observeRead } from './observation-read.js'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'
import ctxmuxArtifacts from './ctxmux-artifact-contract.json' with { type: 'json' }
import {
  Attachment,
  activateRuntime,
  CtxmuxActivationError,
  CtxmuxActivationLaunchError,
  RuntimeActivation,
  type RuntimeActivationPending,
  type RuntimeActivationObservation,
  CtxmuxClient,
  CtxmuxCommandError,
  CtxmuxProtocolError,
  CtxmuxRuntimeIdentityMismatchError,
  CtxmuxUnsupportedCapabilityError,
  PROTOCOL_VERSION,
  NATIVE_TERMINAL_REPLY_VERSION,
  MAX_FRAME_BYTES,
  RUNTIME_CAPABILITY_NATIVE_RECOVERABLE_INPUT,
  RUNTIME_CAPABILITY_NATIVE_RECOVERABLE_STOP,
  RUNTIME_CAPABILITY_NATIVE_START,
  RUNTIME_CAPABILITY_NATIVE_LIST_LIVE,
  RUNTIME_CAPABILITY_OUTPUT_PAGE,
  RUNTIME_CAPABILITY_NATIVE_TERMINAL_READ_POSITION,
  RUNTIME_CAPABILITY_NATIVE_TERMINAL_REPLIES,
  RUNTIME_CAPABILITY_PERSISTENT_STATE,
  RUNTIME_CAPABILITY_PLANNED_EXEC_UPGRADE_CONTINUITY,
  createOperationKey,
  defineRun,
  type OutputChunk,
  type AttachedSnapshot,
  type InputChannel,
  type RecoverableInputOperation,
  type RecoverableStopOperation,
  type AttachmentEvent,
  type AttachmentGapEvent,
  type RunInfo,
  type RunSpec,
  type NativeServiceSnapshot,
  type NativeServiceFailure,
  type RuntimeIdentity
} from '@ctxmux/sdk'
import { AgentMuxError } from './errors.js'
import { isPreparedReplyProfile, nativeTerminalRepliesCoverInput } from './terminal-native-receipt.js'
import { parseCreationRuntime, type AgentMuxCreationRuntime } from './terminal-creation-retirement.js'
import { withCtxmuxStartupDiagnostic } from './ctxmux-startup-diagnostic.js'
import { projectRunStorageFacts, projectStorageFailure } from './run-storage-observation.js'
import type { AgentMuxRunStorageFacts } from './run-storage-contract.js'
import { classifyReplayGap, rawReplayPage } from './ctxmux-replay-gap.js'
import { classifyStreamEnd } from './ctxmux-stream-end.js'
import { probeSocketLiveness } from './socket-liveness.js'
import { AGENTMUX_TERMINAL_PROGRAM, missingHostEnvironmentKeys, removeInheritedHostSignals } from './terminal-environment-policy.js'
import type { AgentMuxRuntimeCompatibilityInput, AgentMuxRunInputData, AgentMuxRuntimeResourceSnapshot, AgentMuxRunAttachmentView, AgentMuxRunAttachmentRequest, AgentMuxTerminalContinuation, AgentMuxNativeService, AgentMuxNativeServiceFailure, AgentMuxTerminalReplyProfile, AgentMuxTerminalReplySelection } from './types.js'
import {
  CTXMUX_MANIFEST_SHA256,
  supportedCtxmuxArtifactPlatform,
  ctxmuxArtifactSource,
  ctxmuxOwnerReceiptPath,
  defaultCtxmuxSocketPath,
  defaultCtxmuxStateDirectory
} from './runtime-paths.js'
import type {
  CtxmuxAdapterDataEvent, CtxmuxAdapterEvent, CtxmuxAdapterGapEvent,
  CtxmuxAdapterObservationEvent, CtxmuxAdapterRun
} from './run-observation.js'

export type * from './run-observation.js'

/** Zero means no authoritative observation has been recorded. */
const unobservedTimestamp = 0


// CTXMUX_COMMIT / CTXMUX_VERSION are exported because they are the SHA-verified originals: this
// module asserts them against the vendored manifest.json before activation (see verifyArtifacts —
// manifest.source.commit === CTXMUX_COMMIT and manifest.product.version === CTXMUX_VERSION, guarded
// by CTXMUX_MANIFEST_SHA256). Bundled artifact diagnostics and terminalEnvironment import these
// instead of retyping them. The serving listener's identity comes from public RuntimeIdentity;
// its source commit is not exposed by that protocol and must not be inferred from this bundle.
export const CTXMUX_COMMIT = ctxmuxArtifactSource().commit
const CTXMUX_TREE = ctxmuxArtifactSource().tree
export const CTXMUX_VERSION = ctxmuxArtifacts.version
// Runtime SDK values reach published consumers through this bundled adapter.
export const CTXMUX_MAX_FRAME_BYTES = MAX_FRAME_BYTES
export const DEFAULT_CTXMUX_INPUT_CURSOR_POLICY = 'exact' satisfies RecoverableInputOperation['cursorPolicy']

/** Immutable Run qualification and ordered input share one physical connection. */
export type CtxmuxAdapterInputChannel = {
  readonly run: CtxmuxAdapterRun
  waitWritable(byteLength: number, signal?: AbortSignal): Promise<void>
  input(data: AgentMuxRunInputData): Promise<{ appliedByteRange: { startByte: number; endByte: number } }>
}

type InputChannelOpening = {
  opening: Promise<CtxmuxAdapterInputChannel>
  channel?: InputChannel
}
const CTXMUX_RUNTIME_BUILD_ID = `ctxmuxd/${CTXMUX_VERSION}`
const REQUIRED_RUNTIME_CAPABILITIES = {
  [RUNTIME_CAPABILITY_NATIVE_START]: 1,
  [RUNTIME_CAPABILITY_NATIVE_RECOVERABLE_INPUT]: 1,
  [RUNTIME_CAPABILITY_NATIVE_RECOVERABLE_STOP]: 1,
  [RUNTIME_CAPABILITY_PERSISTENT_STATE]: 1,
  [RUNTIME_CAPABILITY_PLANNED_EXEC_UPGRADE_CONTINUITY]: 1
} as const
// This bounds one caller's observation, never the daemon's durable-state recovery.
const DAEMON_CONNECT_OBSERVATION_MS = 5_000
const RUN_STATUS_CONCURRENCY = 8
const execFileAsync = promisify(execFile)

type ArtifactDescriptor = {
  name: string
  version: string
  protocol: number
  path: string
  sha256: string
  bytes: number
  mode: string
}

type ArtifactManifest = {
  schema: string
  source: { commit: string; tree: string; worktree_clean: boolean }
  product: { version: string; protocol: number }
  support: { platform: string; architecture: string; transport: string }
  sdk: { archive: { path: string; sha256: string; bytes: number; mode: string } }
  binaries: ArtifactDescriptor[]
}

type VerifiedArtifacts = {
  daemonPath: string
  daemonSha256: string
}

type OwnerReceipt = {
  schema: 'agentmux.ctxmux-owner.v1'
  sourceCommit: string
  sourceTree: string
  manifestSha256: string
  daemonSha256: string
  daemonPath: string
  socketPath: string
  stateDirectory: string
  daemonInstanceId: string
  runtimeId: string
  runtimeBuildId: string
}

export type CtxmuxAdapterStopOperation = {
  daemonInstance: string
  operationKey: string
  runId: string
}

type RunObservationTargets = { runIds: ReadonlySet<string>; retiredRunIds?: ReadonlySet<string> }

export type CtxmuxAdapterAttachment = {
  run: CtxmuxAdapterRun
  replay: CtxmuxAdapterDataEvent[]
  gap: { requestedAfterByte: number; firstAvailableByte: number } | null
  terminal: AgentMuxTerminalContinuation
  resizeRevision: number
}

export type CtxmuxAdapterOutputObservation = CtxmuxAdapterAttachment & {
  close(): Promise<void>
}

export type CtxmuxAdapterInputOperation = {
  ownerInstanceId: string
  operationId: string
  expectedByte: number
  cursorPolicy?: RecoverableInputOperation['cursorPolicy']
  // string 走 UTF-8、Uint8Array 逐字节透传：旧式鼠标上报的 latin1 坐标字节只能走后者，
  // 否则 SDK 的 bytes() 会把 ≥128 的字节 UTF-8 编码成两字节、坐标就错了。
  data: AgentMuxRunInputData
}

type LiveAttachment = {
  attachment: Attachment | null
  token: symbol
  /** Keep the requested representation with the same exact-Run continuation owner. */
  view: AgentMuxRunAttachmentView
  /** Last raw byte published by this process, not a Renderer parse acknowledgement. */
  publishedThroughByte: number
  /** Only raw continuation seeds a fresh UTF-8 decoder from previously published bytes. */
  decodeSeed: Uint8Array
  unavailable?: AgentMuxError
}

function decodeSeed(previous: Uint8Array, next: Uint8Array): Uint8Array {
  return next.byteLength >= 3 ? next.slice(-3) : Uint8Array.from([...previous.slice(next.byteLength - 3), ...next])
}

/** Only this private seam translates the SDK's Gap facts into public Core data. */
function projectGap(event: AttachmentGapEvent): Pick<CtxmuxAdapterGapEvent, 'causes' | 'observation'> {
  const { causes, observation } = event
  return {
    causes: {
      liveEventPressure: causes.live_event_pressure,
      subscriberLag: causes.subscriber_lag,
      sourceDiscontinuity: causes.source_discontinuity,
      terminalCatchup: causes.terminal_catchup,
      geometryLag: causes.geometry_lag,
      clientViewPressure: causes.client_view_pressure,
      unknown: causes.unknown
    },
    observation: {
      attachmentId: observation.attachmentId,
      runtime: observation.runtime === null ? null : {
        runtimeId: observation.runtime.runtimeId, daemonInstanceId: observation.runtime.daemonInstanceId
      },
      runId: observation.runId,
      origins: { daemon: observation.origins.daemon, client: observation.origins.client },
      firstObservedAtUnixMs: observation.firstObservedAtUnixMs,
      lastObservedAtUnixMs: observation.lastObservedAtUnixMs,
      deliveredAtUnixMs: observation.deliveredAtUnixMs,
      receivedOutputHeadByte: observation.receivedOutputHeadByte,
      deliveredThroughByte: observation.deliveredThroughByte,
      requestedAfterByte: observation.requestedAfterByte,
      recoveryAfterByte: observation.recoveryAfterByte,
      missingOutputBytes: observation.missingOutputBytes,
      queue: {
        payloadBudgetBytes: observation.queue.payloadBudgetBytes,
        envelopeBudgetBytes: observation.queue.envelopeBudgetBytes,
        retainedPayloadBytes: observation.queue.retainedPayloadBytes,
        retainedEnvelopeBytes: observation.queue.retainedEnvelopeBytes,
        payloadHighWaterBytes: observation.queue.payloadHighWaterBytes,
        envelopeHighWaterBytes: observation.queue.envelopeHighWaterBytes
      },
      localPressure: observation.localPressure === null ? null : {
        payloadLimitHit: observation.localPressure.payloadLimitHit,
        envelopeLimitHit: observation.localPressure.envelopeLimitHit,
        attemptedPayloadBytes: observation.localPressure.attemptedPayloadBytes,
        attemptedEnvelopeBytes: observation.localPressure.attemptedEnvelopeBytes,
        droppedOutputBytes: observation.localPressure.droppedOutputBytes,
        countersSaturated: observation.localPressure.countersSaturated
      }
    }
  }
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  map: (value: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length)
  let nextIndex = 0
  const worker = async (): Promise<void> => {
    while (true) {
      const index = nextIndex++
      if (index >= values.length) return
      results[index] = await map(values[index]!, index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, worker))
  return results
}

function localProcessEnvironment(): Record<string, string> {
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: AGENTMUX_TERMINAL_PROGRAM,
    // Same SHA-verified source as everywhere else — CTXMUX_VERSION is asserted against manifest.json
    // above; a hand-copied '0.1.0' here would drift on the next artifact bump.
    TERM_PROGRAM_VERSION: CTXMUX_VERSION,
    FORCE_HYPERLINK: '1'
  }
  // AgentMux can itself be started from an Agent/CI shell. Those markers describe the
  // desktop host, not a newly launched Agent, and Claude treats them as a child/CI session
  // (which disables transcript/UI behavior). Explicit Run env overrides are merged after this
  // baseline, so a caller can still opt into one deliberately.
  removeInheritedHostSignals(environment)
  return Object.fromEntries(Object.entries(environment).filter((entry): entry is [string, string] => entry[1] !== undefined))
}

export { defaultCtxmuxSocketPath, defaultCtxmuxStateDirectory }

function artifactDirectory(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '../vendor/ctxmux', `${process.platform}-${process.arch}`)
}

function translateCtxmuxError(error: unknown): AgentMuxError {
  if (error instanceof CtxmuxUnsupportedCapabilityError && error.capability === RUNTIME_CAPABILITY_NATIVE_TERMINAL_READ_POSITION)
    return new AgentMuxError(error.message, 'TERMINAL_READ_POSITION_UNAVAILABLE')
  if (error instanceof CtxmuxProtocolError) {
    if (error.code === 'terminal_read_unavailable')
      return new AgentMuxError(error.message, 'TERMINAL_READ_POSITION_UNAVAILABLE')
    const creation = error.creationFailure
    const storage = error.storageFailure
    const control = error instanceof CtxmuxCommandError ? {
      disposition: error.disposition, confirmedInputBytes: error.confirmedInputBytes
    } : undefined
    return new AgentMuxError(error.message, `CTXMUX_${error.code}`, control?.disposition, control, undefined,
      creation === undefined ? undefined : { operationId: creation.operation_key, disposition: creation.disposition },
      storage === undefined ? undefined : projectStorageFailure(storage))
  }
  return error instanceof AgentMuxError
    ? error
    : new AgentMuxError(
        error instanceof Error ? error.message : String(error),
        'CTXMUX_UNAVAILABLE'
      )
}

async function sha256(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

async function verifyArtifact(
  root: string,
  descriptor: { path: string; sha256: string; bytes: number; mode: string },
  expectedMode: number,
  expectedModeText: string
): Promise<void> {
  if (descriptor.path.startsWith('/') || descriptor.path.includes('..')) {
    throw new AgentMuxError('CtxMux artifact manifest contains an unsafe path.', 'CTXMUX_ARTIFACT_INVALID')
  }
  const path = join(root, descriptor.path)
  const metadata = await stat(path)
  if (
    !metadata.isFile() ||
    descriptor.mode !== expectedModeText ||
    metadata.size !== descriptor.bytes ||
    !await matchesArtifactPermissions(path, metadata.mode, expectedMode) ||
    await sha256(path) !== descriptor.sha256
  ) {
    throw new AgentMuxError(`CtxMux artifact does not match its manifest: ${descriptor.path}`, 'CTXMUX_ARTIFACT_INVALID')
  }
}

async function readArtifactManifest(): Promise<ArtifactManifest> {
  const root = artifactDirectory()
  let manifest: ArtifactManifest
  try {
    const manifestBytes = await readFile(join(root, 'manifest.json'))
    if (createHash('sha256').update(manifestBytes).digest('hex') !== CTXMUX_MANIFEST_SHA256) {
      throw new Error('manifest digest mismatch')
    }
    manifest = JSON.parse(manifestBytes.toString('utf8')) as ArtifactManifest
  } catch (error) {
    throw new AgentMuxError(
      `CtxMux artifact manifest is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      'CTXMUX_ARTIFACT_INVALID'
    )
  }
  if (
    manifest.schema !== 'ctxmux.local-artifacts.v1' ||
    manifest.source.commit !== CTXMUX_COMMIT ||
    manifest.source.tree !== CTXMUX_TREE ||
    manifest.source.worktree_clean !== true ||
    manifest.product.version !== CTXMUX_VERSION ||
    manifest.product.protocol !== PROTOCOL_VERSION ||
    manifest.support.platform !== process.platform ||
    manifest.support.architecture !== process.arch ||
    manifest.support.transport !== 'unix'
  ) {
    throw new AgentMuxError('CtxMux artifact manifest does not match this AgentMux build.', 'CTXMUX_ARTIFACT_INVALID')
  }
  return manifest
}

async function verifyArtifacts(): Promise<VerifiedArtifacts> {
  const root = artifactDirectory(), manifest = await readArtifactManifest()
  await verifyArtifact(root, manifest.sdk.archive, 0o644, '0644')
  const daemon = manifest.binaries.find((binary) => binary.name === 'ctxmuxd')
  const cli = manifest.binaries.find((binary) => binary.name === 'ctxmux')
  if (!daemon || !cli || manifest.binaries.length !== 2) {
    throw new AgentMuxError('CtxMux artifact manifest is missing required binaries.', 'CTXMUX_ARTIFACT_INVALID')
  }
  await Promise.all([
    verifyArtifact(root, daemon, 0o755, '0755'),
    verifyArtifact(root, cli, 0o755, '0755')
  ])
  const daemonPath = join(root, daemon.path)
  try {
    // 没有挂钟预算。这是本机进程打印一行版本号，唯一的失败模式是"它不是我们钉的那个二进制"——
    // 而那由下面的字符串比对判定。加一个挂钟上限只会引入第二种"失败"：机器被压满时它变慢，
    // 于是一个**完好**的二进制被判成不满足版本合同，也就是把调度饥饿报成产物损坏。
    //
    // 实测（负载 ~120，14 核）：同一台机器上解一个 84KB tarball 用了 3 分 42 秒挂钟、
    // 0.01 秒 CPU。5 秒预算在这种负载下必然先触发。而 execFile 超时的报错**从不说自己是超时**
    // （`Command failed: …`，stderr 空，signal=SIGTERM），于是这里会包出一条断言产物损坏的错误，
    // 把用户和排查者一起指向错误的方向——这比慢得多严重：慢只是慢，错误的诊断会让人去换二进制。
    //
    // 真正的卡死由调用方的生命周期负责（守护进程起不来会在 handshake 处显形），不由这一行兜。
    const version = await execFileAsync(daemonPath, ['--version'], {
      maxBuffer: 64 * 1024
    })
    // 括号里是一串**开放的**身份事实，不只有 protocol：ctxmuxd 还在同一对括号里声明它能接受的
    // handoff schema（`--version` 是 exec-in-place 升级前唯一能问出这件事的通道）。所以这里读到
    // protocol 号就停，但**必须**要求它后面紧跟 `,` 或 `)`——否则 `protocol 17` 会把 `protocol 170`
    // 也认成合法，即放过一个真正不兼容的产物。
    //
    // 把 `)` 钉在 protocol 数字后面，正是上游 vendor 构建被打断的原因（`build-local-artifacts.mjs`
    // 那条正则，已由上游 `c35f621` 修掉）：二进制是对的，正则是错的。我们这条断言当时有同一个缺陷，
    // 只是还没撞上——protocol 17 起 ctxmuxd 就会多印一段，于是一个**完好**的产物会被判成合同不符。
    const versionText = version.stdout.trim()
    const versionPrefix = `ctxmuxd ${CTXMUX_VERSION} (protocol ${PROTOCOL_VERSION}`
    const delimiter = versionText.slice(versionPrefix.length, versionPrefix.length + 1)
    if (!versionText.startsWith(versionPrefix) || (delimiter !== ',' && delimiter !== ')')) {
      throw new Error(`unexpected version: ${versionText}`)
    }
  } catch (error) {
    throw new AgentMuxError(
      `CtxMux daemon artifact did not satisfy its public version contract: ${error instanceof Error ? error.message : String(error)}`,
      'CTXMUX_ARTIFACT_INVALID'
    )
  }
  return { daemonPath, daemonSha256: daemon.sha256 }
}

function expectedOwnerReceipt(
  daemonPath: string,
  daemonSha256: string,
  socketPath: string,
  stateDirectory: string,
  runtime: RuntimeIdentity
): OwnerReceipt {
  return {
    schema: 'agentmux.ctxmux-owner.v1',
    sourceCommit: CTXMUX_COMMIT,
    sourceTree: CTXMUX_TREE,
    manifestSha256: CTXMUX_MANIFEST_SHA256,
    daemonSha256,
    daemonPath,
    socketPath,
    stateDirectory,
    daemonInstanceId: runtime.daemonInstanceId,
    runtimeId: runtime.runtimeId,
    runtimeBuildId: runtime.buildId
  }
}

const OWNER_RECEIPT_KEYS = [
  'schema',
  'sourceCommit',
  'sourceTree',
  'manifestSha256',
  'daemonSha256',
  'daemonPath',
  'socketPath',
  'stateDirectory',
  'daemonInstanceId',
  'runtimeId',
  'runtimeBuildId'
].sort()

function ownerReceiptMatchesExpected(receipt: unknown, expected: OwnerReceipt): boolean {
  if (typeof receipt !== 'object' || receipt === null || Array.isArray(receipt)) return false
  const candidate = receipt as Record<string, unknown>
  const keys = Object.keys(candidate).sort()
  return (
    keys.length === OWNER_RECEIPT_KEYS.length &&
    keys.every((key, index) => key === OWNER_RECEIPT_KEYS[index]) &&
    candidate.schema === expected.schema &&
    candidate.sourceCommit === expected.sourceCommit &&
    candidate.sourceTree === expected.sourceTree &&
    candidate.manifestSha256 === expected.manifestSha256 &&
    candidate.daemonSha256 === expected.daemonSha256 &&
    typeof candidate.daemonPath === 'string' &&
    isAbsolute(candidate.daemonPath) &&
    candidate.socketPath === expected.socketPath &&
    candidate.stateDirectory === expected.stateDirectory &&
    candidate.daemonInstanceId === expected.daemonInstanceId &&
    candidate.runtimeId === expected.runtimeId &&
    candidate.runtimeBuildId === expected.runtimeBuildId
  )
}

/** Validate an already-observed listener; this performs no connection or lifecycle action. */
export function assertAgentMuxRuntimeCompatibility(runtime: AgentMuxRuntimeCompatibilityInput): void {
  const missingCapability = Object.entries(REQUIRED_RUNTIME_CAPABILITIES).find(
    ([capability, requiredVersion]) => runtime.capabilities[capability] !== requiredVersion
  )
  if (
    runtime.protocolGeneration !== PROTOCOL_VERSION ||
    runtime.runtimeIdPersistence !== 'state_dir' ||
    runtime.buildId !== CTXMUX_RUNTIME_BUILD_ID ||
    supportedCtxmuxArtifactPlatform(
      runtime.platform === 'macos' ? 'darwin' : runtime.platform,
      runtime.arch === 'aarch64' ? 'arm64' : runtime.arch === 'x86_64' ? 'x64' : runtime.arch
    ) === null ||
    missingCapability
  ) {
    throw new AgentMuxError(
      `The responding CtxMux Runtime does not satisfy the pinned Local contract${missingCapability ? `: ${missingCapability[0]}` : '.'}`,
      'CTXMUX_OWNER_IDENTITY_UNPROVEN'
    )
  }
}

/** Inspect the current listener without borrowing its activation or Run authority. */
export async function inspectCompatibleAgentMuxRuntime(signal: AbortSignal,
  environment?: Readonly<Record<string, string | undefined>>): Promise<RuntimeIdentity | null> {
  const socketPath = defaultCtxmuxSocketPath(environment)
  let runtime: RuntimeIdentity
  try { runtime = await new CtxmuxClient({ socketPath }).runtimeInfo(signal) }
  catch (error) {
    if (signal.aborted || await probeSocketLiveness(socketPath) !== 'dead') throw error
    return null
  }
  assertAgentMuxRuntimeCompatibility(runtime)
  return runtime
}

async function verifyOwnerReceipt(
  socketPath: string,
  stateDirectory: string,
  runtime: RuntimeIdentity
): Promise<void> {
  try {
    const path = ctxmuxOwnerReceiptPath(socketPath, runtime, CTXMUX_MANIFEST_SHA256)
    const metadata = await stat(path)
    const receipt: unknown = JSON.parse(await readFile(path, 'utf8'))
    const manifest = await readArtifactManifest()
    const daemon = manifest.binaries.find(binary => binary.name === 'ctxmuxd')
    if (!daemon) throw new Error('daemon descriptor missing')
    const expected = expectedOwnerReceipt(join(artifactDirectory(), daemon.path), daemon.sha256, socketPath, stateDirectory, runtime)
    if (
      !metadata.isFile() ||
      (metadata.mode & 0o777) !== 0o600 ||
      !ownerReceiptMatchesExpected(receipt, expected)
    ) {
      throw new Error('owner receipt mismatch')
    }
  } catch (error) {
    throw new AgentMuxError(
      `The responding CtxMux peer is not the artifact-owned AgentMux daemon: ${error instanceof Error ? error.message : String(error)}`,
      'CTXMUX_OWNER_IDENTITY_UNPROVEN'
    )
  }
}

async function writeOwnerReceipt(
  artifacts: VerifiedArtifacts,
  socketPath: string,
  stateDirectory: string,
  runtime: RuntimeIdentity
): Promise<void> {
  const path = ctxmuxOwnerReceiptPath(socketPath, runtime, CTXMUX_MANIFEST_SHA256)
  const temporaryPath = join(dirname(path), `.owner-${process.pid}-${mintObjectId()}.json`)
  try {
    await writeFile(
      temporaryPath,
      `${JSON.stringify(expectedOwnerReceipt(artifacts.daemonPath, artifacts.daemonSha256, socketPath, stateDirectory, runtime))}\n`,
      { encoding: 'utf8', mode: 0o600, flag: 'wx' }
    )
    await rename(temporaryPath, path)
    await chmod(path, 0o600)
  } finally {
    await rm(temporaryPath, { force: true })
  }
}

type ActivationHandle = RuntimeActivation | RuntimeActivationPending

/** Product launch provenance only. The SDK handle owns every child/readiness fact. */
type ArtifactActivation = {
  artifacts: VerifiedArtifacts
  stateDirectory: string
  handle: Promise<ActivationHandle>
  receiptFailure?: AgentMuxError
  /** The exact instance whose product receipt this launch has durably recorded. */
  receiptInstanceId?: string
  receiptWrite?: Promise<void>
}
const artifactActivations = new Map<string, ArtifactActivation>()

/** Serialize only the gap between an absent endpoint and SDK readiness. The
 * daemon owns its state lock. This empty Core lock never proves ownership. */
async function startActivation(artifacts: VerifiedArtifacts, socketPath: string, stateDirectory: string,
  signal: AbortSignal): Promise<ActivationHandle> {
  const launchLock = createRequire(import.meta.url)('fs-native-extensions') as { tryLock(fd: number): boolean }
  const lease = await open(join(dirname(stateDirectory), 'ctxmux-activation.lock'), 'a+', 0o600)
  let retained = false
  try {
    for (let backoff = 10; !launchLock.tryLock(lease.fd); backoff = Math.min(200, backoff * 2)) {
      signal.throwIfAborted()
      // Another launcher may be unable to publish its receipt even though the
      // listener is already serving. Return to the caller's original Hello.
      if (await probeSocketLiveness(socketPath, signal) !== 'dead')
        throw new AgentMuxError('A peer is starting this Runtime. Check the original listener.', 'CTXMUX_STARTUP_PENDING')
      await delay(backoff, undefined, { signal })
    }
    signal.throwIfAborted()
    // The SDK rechecks the endpoint after acquisition, before spawning.
    const handle = await activateRuntime({ executable: artifacts.daemonPath, socketPath, stateDir: stateDirectory,
      env: localProcessEnvironment(), timeoutMs: DAEMON_CONNECT_OBSERVATION_MS, signal,
      childDisposition: { mode: 'detached', stderr: 'pipe' },
      expectedBuildId: CTXMUX_RUNTIME_BUILD_ID, requiredCapabilities: REQUIRED_RUNTIME_CAPABILITIES
    }).catch((error: unknown) => {
      if (error instanceof CtxmuxActivationError && error.pending) return error.pending
      throw error
    })
    // A cancelled reader does not end the child. Release on the SDK fact even
    // if the initiating client has already disconnected.
    const unfinished = (value: RuntimeActivationObservation) =>
      !value.childExit && (value.readiness === 'pending' || value.readiness === 'rejected')
    if (unfinished(handle.observation)) {
      const unsubscribe = handle.onObservation(value => {
        if (!retained || unfinished(value)) return
        retained = false
        unsubscribe()
        void lease.close().catch(() => { /* The original listener remains independently usable. */ })
      })
      // onObservation delivers the current snapshot synchronously.
      retained = unfinished(handle.observation)
      if (!retained) unsubscribe()
    }
    return handle
  } finally { if (!retained) await lease.close() }
}

function activateArtifact(artifacts: VerifiedArtifacts, socketPath: string, stateDirectory: string,
  signal: AbortSignal): ArtifactActivation {
  const entry: ArtifactActivation = {
    artifacts, stateDirectory,
    handle: startActivation(artifacts, socketPath, stateDirectory, signal).catch((error: unknown) => {
      if (artifactActivations.get(socketPath) === entry) artifactActivations.delete(socketPath)
      throw error
    })
  }
  artifactActivations.set(socketPath, entry)
  void entry.handle.then(handle => {
    if (handle instanceof RuntimeActivation && !handle.spawned) {
      if (artifactActivations.get(socketPath) === entry) artifactActivations.delete(socketPath)
      return
    }
    let release: (() => void) | undefined
    const remove = (observation: RuntimeActivationObservation): void => {
      if (!observation.childExit) return
      if (artifactActivations.get(socketPath) === entry) artifactActivations.delete(socketPath)
      release?.()
    }
    release = handle.onObservation(remove)
    if (handle.observation.childExit) release()
  }, () => {})
  return entry
}

async function recordActivationReceipt(entry: ArtifactActivation, socketPath: string,
  selected: RuntimeActivation): Promise<void> {
  if (!selected.spawned || entry.receiptInstanceId === selected.runtime.daemonInstanceId) return
  assertAgentMuxRuntimeCompatibility(selected.runtime)
  if (entry.receiptWrite) return await entry.receiptWrite
  const writing = (async () => {
    if (artifactActivations.get(socketPath) !== entry || selected.observation.childExit) return
    try {
      await writeOwnerReceipt(entry.artifacts, socketPath, entry.stateDirectory, selected.runtime)
      delete entry.receiptFailure
      entry.receiptInstanceId = selected.runtime.daemonInstanceId
    } catch (error) {
      entry.receiptFailure = new AgentMuxError(
        `CtxMux owner receipt could not be recorded: ${String(error)}. The compatible Runtime remains available.`,
        'CTXMUX_OWNER_IDENTITY_UNPROVEN'
      )
      throw entry.receiptFailure
    }
  })()
  entry.receiptWrite = writing
  try { await writing }
  finally { if (entry.receiptWrite === writing) delete entry.receiptWrite }
}

function activationDiagnostic(observation: RuntimeActivationObservation): AgentMuxError | undefined {
  const provenanceFailure = observation.readinessFailure ?? observation.selectionFailure
  if (provenanceFailure) return withCtxmuxStartupDiagnostic(new AgentMuxError(
    provenanceFailure.message, 'CTXMUX_OWNER_IDENTITY_UNPROVEN'), observation.diagnostic ?? '') as AgentMuxError
  if (observation.diagnosticFailure) return new AgentMuxError(
    `CtxMux diagnostic channel failed: ${observation.diagnosticFailure.message}. Runtime and Run availability are observed separately.`,
    'CTXMUX_DIAGNOSTIC_CHANNEL_UNAVAILABLE')
  return undefined
}

function decodeChunk(
  runId: string,
  decoder: TextDecoder,
  chunk: OutputChunk
): CtxmuxAdapterDataEvent {
  const dataBytes = Uint8Array.from(chunk.data)
  return {
    type: 'data',
    runId,
    startByte: chunk.start_byte,
    endByte: chunk.end_byte,
    data: decoder.decode(dataBytes, { stream: true }),
    dataBytes
  }
}

function nativeReplyProfile(run: RunInfo): AgentMuxTerminalReplyProfile | undefined {
  const profile = run.spec?.terminal_replies
  if (!profile || run.backend.type !== 'native') return undefined
  return typeof profile === 'string' ? profile : 'xterm_sixel_with_default_colors'
}

type OwnerConfirmedSize = { cols: number; rows: number }

/**
 * `RunInfo.current_size` is the snapshot authority: the size an owner confirmed for the PTY as it is
 * now. `null` is the protocol's explicit unknown and must NOT be replaced by `RunSpec.size` — that one
 * is the size requested at launch and stops being the current value the moment anything resizes.
 *
 * Since protocol 16 the field is REQUIRED on every snapshot (no `skip_serializing_if` on the Rust
 * struct), so every projection has a real answer and there is no "field absent" case to fall back
 * from. There used to be a local ledger of resizes we issued, standing in while the field did not
 * exist; it is gone, because the daemon's own answer now arrives ahead of it on every path — the
 * resize response snapshots `current_size` strictly after committing `applied_size` (both read the
 * one native-control mutex, on the one thread), so the ledger could only ever have restated what the
 * snapshot already said.
 */
function snapshotCurrentSize(run: RunInfo): OwnerConfirmedSize | null {
  return run.current_size
}

function liveResizedSize(event: AttachmentEvent): OwnerConfirmedSize | null {
  if (event.type !== 'resized') return null
  const size = event.size
  if (
    !Number.isInteger(size.cols) ||
    size.cols <= 0 ||
    !Number.isInteger(size.rows) ||
    size.rows <= 0
  ) {
    return null
  }
  return { cols: size.cols, rows: size.rows }
}

function projectServiceFailure(reason: NativeServiceFailure): AgentMuxNativeServiceFailure {
  return typeof reason === 'string' ? reason : {
    ownerIoFailed: { stage: reason.owner_io_failed.stage, osError: reason.owner_io_failed.os_error }
  }
}

function projectNativeService(service: NativeServiceSnapshot): AgentMuxNativeService {
  return {
    revision: service.revision,
    owner: service.owner.type === 'stopped'
      ? { type: 'stopped', reason: projectServiceFailure(service.owner.reason) } : { ...service.owner },
    output: service.output.type === 'unavailable'
      ? { type: 'unavailable', reason: projectServiceFailure(service.output.reason) } : { ...service.output },
    input: {
      phase: service.input.phase.type === 'unavailable'
        ? { type: 'unavailable', reason: projectServiceFailure(service.input.phase.reason) } : { ...service.input.phase },
      unsettledCommands: service.input.unsettled_commands,
      unsettledRequestBytes: service.input.unsettled_request_bytes,
      writeBlocked: service.input.write_blocked,
      completedInputBytes: service.input.completed_input_bytes,
      currentSize: service.input.current_size,
      activeConfirmedBytes: service.input.active_confirmed_bytes
    },
    terminalFault: service.terminal_fault === null ? null : {
      stage: service.terminal_fault.stage, throughByte: service.terminal_fault.through_byte
    }
  }
}

export class CtxmuxRunAdapter {
  constructor(private readonly newRunReplyProfile?: AgentMuxTerminalReplySelection) {}

  readonly socketPath = defaultCtxmuxSocketPath()
  readonly stateDirectory = defaultCtxmuxStateDirectory()
  private client: CtxmuxClient | null = null
  private runtime: RuntimeIdentity | null = null
  private observedActivation: { entry: ArtifactActivation; handle: ActivationHandle; release: () => void } | null = null
  private readonly connectionObservations = new Set<AbortController>()
  private connectionEpoch = 0
  private activationReceiptRead: ArtifactActivation | null = null
  private activationListener: { ready(): void; exited: ((error: AgentMuxError) => void) | undefined } | null = null
  /** Compatibility is independent of whether this process owns daemon cleanup rights. */
  private ownership: 'owned' | 'unverified' | null = null
  get runtimeOwnership(): 'owned' | 'unverified' | null {
    if (this.runtime && this.observedActivation?.entry.receiptInstanceId === this.runtime.daemonInstanceId) return 'owned'
    return this.ownership
  }
  private readonly attachments = new Map<string, LiveAttachment>()
  private readonly attachmentOpenings = new Map<string, symbol>()
  private readonly inputChannels = new Map<string, InputChannelOpening>()

  private eventListener: ((event: CtxmuxAdapterEvent) => void) | null = null
  private errorListener: ((error: AgentMuxError, runId?: string) => void) | null = null
  private connectionLostListener: (() => void) | null = null

  private projectRun(run: RunInfo): CtxmuxAdapterRun {
    // A terminal snapshot is authoritative even when the wire ended before its event arrived.
    if (run.state.type !== 'running' && this.attachments.get(run.id)?.attachment === null) {
      this.attachments.delete(run.id)
    }
    const size = snapshotCurrentSize(run)
    const terminalReplyProfile = nativeReplyProfile(run)
    return {
      runId: run.id,
      lifecycleOperationId: run.spec?.env.AGENTMUX_LIFECYCLE_OPERATION_ID ?? null,
      ...(run.state.type === 'exited' && run.spec?.env.AGENTMUX_HOOK_NODE ? { managedHookNode: run.spec.env.AGENTMUX_HOOK_NODE } : {}),
      program: run.spec?.program ?? null,
      args: run.spec?.args ?? [],
      workspacePath: run.spec?.cwd ?? null,
      pid: run.pid,
      state: run.state,
      cols: size?.cols ?? null,
      rows: size?.rows ?? null,
      latestOutputBytes: run.latest_output_bytes,
      firstAvailableByte: run.first_available_byte,
      acceptedInputBytes: run.applied_input_bytes,
      nativeService: run.native_service === null ? null : projectNativeService(run.native_service),
      ...(terminalReplyProfile === undefined ? {} : { terminalReplyProfile })
    }
  }

  onEvent(listener: (event: CtxmuxAdapterEvent) => void): () => void {
    this.eventListener = listener
    return () => {
      if (this.eventListener === listener) this.eventListener = null
    }
  }

  onError(listener: (error: AgentMuxError, runId?: string) => void): () => void {
    this.errorListener = listener
    const observed = this.observedActivation
    const failure = observed && (observed.entry.receiptFailure ?? activationDiagnostic(observed.handle.observation))
    if (failure) this.reportActivationError(failure)
    return () => {
      if (this.errorListener === listener) this.errorListener = null
    }
  }

  /**
   * Runtime recovery is separate from one Attachment's independent observation.
   * Only evidence covering the current connection generation may invalidate it.
   */
  onConnectionLost(listener: () => void): () => void {
    this.connectionLostListener = listener
    return () => {
      if (this.connectionLostListener === listener) this.connectionLostListener = null
    }
  }

  /** A bounded Hello wait does not own the lifetime of the original launch. */
  onConnectionAvailable(ready: () => void, exited?: (error: AgentMuxError) => void): () => void {
    const listener = { ready, exited }
    this.activationListener = listener
    return () => { if (this.activationListener === listener) this.activationListener = null }
  }

  /**
   * 把实时连接标记为丢失：拆掉所有 attachment、把 client/runtime 置空（于是 {@link isConnected} 如实
   * 报 false、后续控制操作经 requireClient 响亮失败、connect() 会重建），再通知 listener。
   *
   * 幂等：client 已为 null（已断或已主动 disconnect）时直接返回，避免重连风暴里重复通知。
   */
  private markConnectionLost(): void {
    if (this.client === null) return
    this.resetConnection()
    this.client = null
    this.runtime = null
    this.ownership = null
    this.connectionLostListener?.()
  }

  async connect(options?: { refreshEndpointForRun?: string; signal?: AbortSignal }): Promise<void> {
    if (this.client !== null && !options?.refreshEndpointForRun) {
      const observed = this.observedActivation
      if (observed) this.observeActivationReceipt(observed.entry, observed.handle, this.connectionEpoch)
      return
    }
    // A new attempt cannot inherit a previous child's PID or late stderr.
    if (this.observedActivation?.handle.observation.childExit) {
      this.observedActivation.release()
      this.observedActivation = null
    }
    const controller = new AbortController(), epoch = this.connectionEpoch
    this.connectionObservations.add(controller)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(DAEMON_CONNECT_OBSERVATION_MS),
      ...(options?.signal ? [options.signal] : [])])
    try { await this.connectObserved(options, signal, epoch) }
    catch (error) {
      if (signal.aborted) {
        const observation = this.observedActivation?.handle.observation
        throw withCtxmuxStartupDiagnostic(new AgentMuxError(
          `CtxMux connection observation ended before confirmation${observation ? ` (readiness ${observation.readiness}, PID ${observation.childPid ?? 'unknown'})` : ' at public Hello'}. ` +
          'The original Runtime and activation were kept; retry this connection.',
          controller.signal.aborted || options?.signal?.aborted ? 'CONTROL_CANCELLED' : 'CTXMUX_STARTUP_PENDING'), observation?.diagnostic ?? '')
      }
      if (error instanceof CtxmuxActivationError) {
        const diagnostic = error.pending?.observation.diagnostic ??
          (error instanceof CtxmuxActivationLaunchError ? error.stderr : undefined)
        const code = error.code.startsWith('readiness_') ? 'CTXMUX_OWNER_IDENTITY_UNPROVEN' : 'CTXMUX_UNAVAILABLE'
        throw withCtxmuxStartupDiagnostic(new AgentMuxError(error.message, code), diagnostic ?? '')
      }
      throw error
    } finally { this.connectionObservations.delete(controller) }
  }

  private async connectObserved(options: { refreshEndpointForRun?: string } | undefined,
    signal: AbortSignal, epoch: number): Promise<void> {
    const previousClient = this.client, previousRuntime = this.runtime
    const diagnosticsClient = new CtxmuxClient({ socketPath: this.socketPath })
    const observeRuntime = () => options?.refreshEndpointForRun
      ? observeRead(this.readRuntimeEndpoint(options.refreshEndpointForRun, previousRuntime), signal)
      : diagnosticsClient.runtimeInfo(signal)
    let runtime: RuntimeIdentity | null = null
    try {
      runtime = await observeRuntime()
      assertAgentMuxRuntimeCompatibility(runtime)
    } catch (error) {
      if (runtime !== null || signal.aborted) throw error
      let entry = artifactActivations.get(this.socketPath)
      if (!entry) {
        if (await probeSocketLiveness(this.socketPath) !== 'dead') throw error
        signal.throwIfAborted()
        entry = artifactActivations.get(this.socketPath)
        if (!entry) {
          const artifacts = await verifyArtifacts()
          await Promise.all([
            mkdir(dirname(this.socketPath), { recursive: true, mode: 0o700 }),
            mkdir(this.stateDirectory, { recursive: true, mode: 0o700 })
          ])
          await Promise.all([
            chmod(dirname(this.socketPath), 0o700), chmod(this.stateDirectory, 0o700)
          ])
          signal.throwIfAborted()
          entry = artifactActivations.get(this.socketPath) ?? activateArtifact(artifacts, this.socketPath, this.stateDirectory, signal)
        }
      }
      this.assertActivationDirectory(entry)
      const original = entry
      // The launch wait may end just before the SDK returns its retained handle.
      // Keep the owner's notification even when this particular reader has ended.
      void original.handle.then(handle => this.watchActivation(original, handle, epoch), () => {})
      let observationError: unknown
      try {
        const handle = await observeRead(entry.handle, signal)
        this.watchActivation(entry, handle, epoch)
        const selected = handle instanceof RuntimeActivation ? handle : await handle.wait({ timeoutMs: DAEMON_CONNECT_OBSERVATION_MS, signal })
        // Product receipt publication is observation, not a prerequisite for this listener.
        this.observeActivationReceipt(entry, selected, epoch)
      } catch (error) { observationError = error }
      try {
        // A failed launcher observation does not revoke a compatible listener.
        // Only the SDK's matching ready/Hello selection proves child ownership.
        runtime = await observeRuntime()
        assertAgentMuxRuntimeCompatibility(runtime)
      } catch (error) {
        if (runtime !== null) throw error
        throw observationError ?? error
      }
    }
    signal.throwIfAborted()
    if (previousRuntime && previousRuntime.runtimeId !== runtime.runtimeId) throw new AgentMuxError(
      'The endpoint does not confirm the original durable Runtime. Its existing readers and references were retained.', 'RUNTIME_OWNER_MISMATCH')
    const namespace = await stat(dirname(this.socketPath))
    if (typeof process.getuid === 'function' && namespace.uid !== process.getuid()) throw new AgentMuxError(
      'CtxMux socket directory belongs to another user. The existing Runtime was kept; connect through a directory owned by the current user.',
      'CTXMUX_OWNER_IDENTITY_UNPROVEN')
    if (typeof process.getuid !== 'function' || (namespace.mode & 0o077) !== 0) await chmod(dirname(this.socketPath), 0o700)
    const entry = artifactActivations.get(this.socketPath)
    if (entry) {
      this.assertActivationDirectory(entry)
      // A serving listener is usable before an unrelated launch receipt completes.
      void entry.handle.then(handle => {
        this.watchActivation(entry, handle, epoch)
        if (epoch === this.connectionEpoch) this.observeActivationReceipt(entry, handle, epoch)
      }, () => {})
    }
    let ownership: 'owned' | 'unverified'
    try {
      if (entry?.receiptInstanceId !== runtime.daemonInstanceId) await verifyOwnerReceipt(this.socketPath, this.stateDirectory, runtime)
      ownership = 'owned'
    }
    catch (error) {
      if (error instanceof AgentMuxError && error.code === 'CTXMUX_OWNER_IDENTITY_UNPROVEN') ownership = 'unverified'
      else throw error
    }
    signal.throwIfAborted()
    if (epoch !== this.connectionEpoch || this.client !== previousClient || this.runtime !== previousRuntime) throw new AgentMuxError(
      'The original Runtime connection was superseded while its endpoint was being confirmed.', 'CONTROL_CANCELLED')
    this.acceptRuntime(runtime, ownership)
  }

  private assertActivationDirectory(entry: ArtifactActivation): void {
    if (entry.stateDirectory !== this.stateDirectory) throw new AgentMuxError(
      'A CtxMux child is already starting at this socket for another state directory. Its process was kept.',
      'CTXMUX_OWNER_IDENTITY_UNPROVEN')
  }

  /** A product receipt observation over the SDK owner; never another activation. */
  private observeActivationReceipt(entry: ArtifactActivation, handle: ActivationHandle, epoch: number): void {
    const observation = handle.observation
    if (this.activationReceiptRead === entry || observation.childExit || observation.readiness !== 'published' ||
      (entry.receiptInstanceId !== undefined && entry.receiptInstanceId === observation.selectedRuntime?.daemonInstanceId)) return
    const controller = new AbortController()
    this.connectionObservations.add(controller)
    const signal = controller.signal
    this.activationReceiptRead = entry
    const current = () => epoch === this.connectionEpoch && this.observedActivation?.entry === entry &&
      !this.observedActivation.handle.observation.childExit
    void Promise.resolve().then(async () => {
      const selected = handle instanceof RuntimeActivation ? handle : await handle.wait({ timeoutMs: DAEMON_CONNECT_OBSERVATION_MS, signal })
      if (!current()) return
      try {
        await recordActivationReceipt(entry, this.socketPath, selected)
        if (current() && entry.receiptInstanceId === selected.runtime.daemonInstanceId &&
          this.runtime?.daemonInstanceId === selected.runtime.daemonInstanceId) this.ownership = 'owned'
      } catch (error) { if (current()) this.reportActivationError(translateCtxmuxError(error)) }
      if (current()) {
        try { this.activationListener?.ready() } catch { /* Observers cannot change the original owner. */ }
      }
    }).catch(error => {
      // SDK observation publishes its current selection failure. A cancelled
      // reader ends only this wait and has no new owner failure to publish.
      if (!signal.aborted && !(error instanceof CtxmuxActivationError) && current()) this.reportActivationError(translateCtxmuxError(error))
    }).finally(() => {
      this.connectionObservations.delete(controller)
      if (this.activationReceiptRead === entry) this.activationReceiptRead = null
    })
  }

  private reportActivationError(error: AgentMuxError): void {
    try { this.errorListener?.(error) } catch { /* Presentation callbacks cannot revoke healthy Runtime work. */ }
  }

  private watchActivation(entry: ArtifactActivation, handle: ActivationHandle, epoch: number): void {
    if (epoch !== this.connectionEpoch || this.observedActivation?.handle === handle) return
    this.observedActivation?.release()
    const observationOwner = { entry, handle, release: () => {} }
    this.observedActivation = observationOwner
    let lastFailure: string | undefined, lastExit: string | undefined, published = false
    observationOwner.release = handle.onObservation(observation => {
      if (this.observedActivation !== observationOwner) return
      // Apply owner facts before notifying optional observers, whose exceptions
      // must not suppress child exit or the original readiness continuation.
      if (observation.childExit) {
        if (this.runtime && observation.selectedRuntime?.daemonInstanceId === this.runtime.daemonInstanceId) this.markConnectionLost()
        else if (!this.runtime) {
          // stderr and exit are independent SDK facts. A final diagnostic can follow exit.
          const { code, signal } = observation.childExit
          const failure = withCtxmuxStartupDiagnostic(new AgentMuxError(
            `CtxMux launch (PID ${observation.childPid ?? 'unknown'}) exited before connection confirmation (${signal ?? code ?? 'unknown'}).`,
            'CTXMUX_UNAVAILABLE'), observation.diagnostic ?? '') as AgentMuxError
          if (lastExit !== failure.message) {
            lastExit = failure.message
            this.activationListener?.exited?.(failure)
          }
        }
      } else if (observation.readiness === 'published' && !published) {
        published = true
        this.observeActivationReceipt(entry, handle, epoch)
      }
      const failure = activationDiagnostic(observation)
      if (failure && failure.message !== lastFailure) this.reportActivationError(failure)
      lastFailure = failure?.message
    })
    if (this.observedActivation !== observationOwner) observationOwner.release()
  }

  private acceptRuntime(runtime: RuntimeIdentity, ownership: 'owned' | 'unverified' | null): void {
    this.ownership = ownership
    if (isDeepStrictEqual(this.runtime, runtime)) return
    this.closeInputChannels()
    this.runtime = runtime
    this.client = new CtxmuxClient({
      socketPath: this.socketPath,
      expectedRuntimeIdentity: runtime,
      requiredCapabilities: REQUIRED_RUNTIME_CAPABILITIES
    })
    const observation = this.observedActivation?.handle.observation
    if (observation?.childExit && observation.selectedRuntime?.daemonInstanceId === runtime.daemonInstanceId) this.markConnectionLost()
  }

  /** Reconfirm this endpoint using one exact Run's disposable public observation.
   * Failure keeps the original dispatch fence and every established reader. */
  async reobserveConnection(runId: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const client = this.requireClient(), previous = this.runtime
    const runtime = await this.readRuntimeEndpoint(runId, previous)
    signal?.throwIfAborted()
    if (this.client !== client || this.runtime !== previous) throw new AgentMuxError(
      'The original Runtime observation was superseded.', 'CONTROL_CANCELLED')
    assertAgentMuxRuntimeCompatibility(runtime)
    if (previous?.runtimeId !== runtime.runtimeId) throw new AgentMuxError(
      'The endpoint does not confirm the original durable Runtime. Its existing readers and references were retained.', 'RUNTIME_OWNER_MISMATCH')
    this.acceptRuntime(runtime, previous.daemonInstanceId === runtime.daemonInstanceId ? this.ownership : 'unverified')
  }

  private async readRuntimeEndpoint(runId: string, previous: RuntimeIdentity | null): Promise<RuntimeIdentity> {
    const diagnostic = new CtxmuxClient({ socketPath: this.socketPath,
      ...(previous ? { expectedRuntimeIdentity: previous } : {}),
      foregroundObservationTimeoutMs: DAEMON_CONNECT_OBSERVATION_MS })
    try { return (await diagnostic.observeForeground({ runId })).runtime }
    catch (error) {
      // The pinned dispatch handshake precedes this exact Run read. A missing Run
      // cannot erase that identity confirmation or hold endpoint recovery forever.
      if (error instanceof CtxmuxRuntimeIdentityMismatchError) return error.actual
      if (previous && error instanceof CtxmuxProtocolError && error.code === 'run_not_found') return previous
      throw error
    }
  }

  /** One exact Run, optional observation capability; never a connection or input prerequisite. */
  async observeStorage(runId: string): Promise<{ status: 'observed'; storage: AgentMuxRunStorageFacts } |
    { status: 'unsupported'; message: string }> {
    const client = this.requireClient()
    if (typeof client.observeStorage !== 'function') {
      return { status: 'unsupported', message: 'This client bundle does not expose Runtime storage diagnostics. Its existing Runs and input remain available; capacity and persistence details are unknown.' }
    }
    try {
      const result = await client.observeStorage(runId)
      if (result.observation.run_id !== runId) {
        throw new AgentMuxError('Storage observation belongs to another Run.', 'CONTROL_PROTOCOL_ERROR')
      }
      return { status: 'observed', storage: projectRunStorageFacts(result.observation) }
    } catch (error) {
      if (error instanceof CtxmuxUnsupportedCapabilityError && error.capability === 'services.storage_observation') {
        return { status: 'unsupported', message: 'This Runtime does not expose storage diagnostics. Its Runs and input remain available; capacity and persistence failure details are unknown.' }
      }
      if (error instanceof CtxmuxProtocolError && !(error instanceof CtxmuxUnsupportedCapabilityError)) throw translateCtxmuxError(error)
      throw error
    }
  }

  /** Confirm original input bytes without opening an Attachment or changing the input cursor. */
  async confirmNativeTerminalReplyInput(
    run: CtxmuxAdapterRun, intervals: readonly { startByte: number; endByte: number }[], signal?: AbortSignal
  ): Promise<boolean> {
    const client = this.client, epoch = this.connectionEpoch, owner = this.runtime
    if (!run.terminalReplyProfile || !client || !owner || !intervals.length) return false
    try {
      // Query offsets are output coordinates. An older query may be applied inside this input interval.
      const { runtime, observation } = await client.observeTerminalReplies(run.runId, 0, { ...(signal ? { signal } : {}) })
      return this.client === client && epoch === this.connectionEpoch && owner.runtimeId === runtime.runtimeId &&
        owner.daemonInstanceId === runtime.daemonInstanceId && intervals.every(({ startByte, endByte }) =>
          nativeTerminalRepliesCoverInput(observation, run, startByte, endByte))
    } catch {
      return false
    }
  }

  /** A failed wire/setup keeps exact-Run continuation; it never persists output state. */
  resetConnection(): void {
    this.connectionEpoch++
    this.closeInputChannels()
    for (const controller of this.connectionObservations) controller.abort()
    this.connectionObservations.clear()
    this.observedActivation?.release()
    this.observedActivation = null
    this.activationReceiptRead = null
    this.attachmentOpenings.clear()
    for (const [runId, owner] of this.attachments) {
      owner.attachment?.close()
      this.attachments.set(runId, { ...owner, attachment: null, token: Symbol(runId) })
    }
    this.client = null
    this.runtime = null
    this.ownership = null
  }

  disconnect(): void {
    this.resetConnection()
    this.attachments.clear()
  }

  continuationByte(runId: string): number {
    return this.attachments.get(runId)?.publishedThroughByte ?? 0
  }

  continuationView(runId: string): AgentMuxRunAttachmentView {
    return this.attachments.get(runId)?.view ?? 'raw'
  }

  isConnected(): boolean {
    return this.client !== null
  }

  identity(): { daemonInstanceId: string; protocolVersion: number; buildIdentity: string } {
    if (this.runtime === null) {
      throw new AgentMuxError('AgentMux client is not connected.', 'CTXMUX_DISCONNECTED')
    }
    return {
      daemonInstanceId: this.runtime.daemonInstanceId,
      protocolVersion: this.runtime.protocolGeneration,
      buildIdentity: this.runtime.buildId
    }
  }

  /** Read thin public pages directly: resource observation never needs launch specs or status hydration. */
  async resourceSnapshot(options?: { signal?: AbortSignal }): Promise<AgentMuxRuntimeResourceSnapshot> {
    return (await this.resourceInventory(options, false)).resources
  }

  /** Internal thin Native facts; only the semantic Client interprets Session bindings. */
  async resourceInventory(options?: { signal?: AbortSignal }, retainRunningIds = true): Promise<{ resources: AgentMuxRuntimeResourceSnapshot; runningRunIds: readonly string[] }> {
    options?.signal?.throwIfAborted()
    const snapshot: AgentMuxRuntimeResourceSnapshot = {
      observedAt: unobservedTimestamp,
      runCount: 0,
      runningRuns: 0,
      terminatedRuns: 0,
      terminatedUnattachedRuns: 0,
      attachments: 0,
      retainedOutputBytes: 0
    }
    const runningRunIds: string[] = []
    try {
      const client = this.requireClient()
      let cursor: string | null = null
      do {
        options?.signal?.throwIfAborted()
        const page: Awaited<ReturnType<CtxmuxClient['listPage']>> = await observeRead(client.listPage(cursor), options?.signal)
        options?.signal?.throwIfAborted()
        for (const run of page.runs) {
          snapshot.runCount += 1
          if (run.state.type === 'running') { snapshot.runningRuns += 1; if (retainRunningIds) runningRunIds.push(run.id) }
          else {
            snapshot.terminatedRuns += 1
            if (run.attachments === 0) snapshot.terminatedUnattachedRuns += 1
          }
          snapshot.attachments += run.attachments
          snapshot.retainedOutputBytes += run.retained_output_bytes
        }
        cursor = page.nextCursor
      } while (cursor !== null)
      snapshot.observedAt = Date.now()
      return { resources: snapshot, runningRunIds }
    } catch (error) {
      throw translateCtxmuxError(error)
    }
  }

  /** One bounded source page; no unrelated Run status is hydrated. */
  async listPage(after: string | null, limit: number): Promise<{ runs: CtxmuxAdapterRun[]; nextCursor: string | null }> {
    try {
      const page = await this.requireClient().listPage(after, limit)
      const runs = await mapWithConcurrency(page.runs, RUN_STATUS_CONCURRENCY, async summary => {
        try { return this.projectRun(await this.requireClient().status(summary.id)) }
        catch (error) { if (translateCtxmuxError(error).code === 'CTXMUX_run_not_found') return null; throw error }
      })
      return { runs: runs.flatMap(run => run ? [run] : []), nextCursor: page.nextCursor }
    } catch (error) { throw translateCtxmuxError(error) }
  }

  private async listRunningRunIds(): Promise<string[]> {
    const client = this.requireClient()
    if (this.runtime?.capabilities[RUNTIME_CAPABILITY_NATIVE_LIST_LIVE] === 1) {
      return (await client.listLive()).map(run => run.id)
    }
    // Earlier protocol-25 owners still serve their original Runs. Keep one thin page at a time.
    const ids: string[] = []
    let cursor: string | null = null
    do {
      const page: Awaited<ReturnType<CtxmuxClient['listPage']>> = await client.listPage(cursor)
      for (const run of page.runs) if (run.state.type === 'running') ids.push(run.id)
      cursor = page.nextCursor
    } while (cursor !== null)
    return ids
  }

  /** Discover active subjects and hydrate only exact Status observations. */
  async list(
    onUnavailable?: (runId: string, error: AgentMuxError) => void,
    scope?: { targets: RunObservationTargets | Promise<RunObservationTargets>; includeRunning?: true }
  ): Promise<CtxmuxAdapterRun[]> {
    try {
      const [discovered, targets] = await Promise.all([
        !scope ? Promise.resolve().then(async () => (await this.requireClient().list()).map(run => run.id))
          : scope.includeRunning ? this.listRunningRunIds() : [],
        scope?.targets
      ])
      const ids = new Set(targets?.runIds)
      for (const runId of discovered) ids.add(runId)
      const selected = [...ids].filter(runId => !targets?.retiredRunIds?.has(runId))
      const runs = await mapWithConcurrency(selected, RUN_STATUS_CONCURRENCY, async runId => {
        try {
          return await this.requireClient().status(runId)
        } catch (error) {
          const diagnostic = translateCtxmuxError(error)
          // The directory is paged non-atomically. A disappearing row is omitted; other failures stay explicit.
          if (diagnostic.code === 'CTXMUX_run_not_found') {
            if (this.attachments.get(runId)?.attachment === null) this.attachments.delete(runId)
            return null
          }
          if (!onUnavailable) throw diagnostic
          onUnavailable(runId, diagnostic)
          return null
        }
      })
      return runs.flatMap((run) => (run === null ? [] : [this.projectRun(run)]))
    } catch (error) {
      throw translateCtxmuxError(error)
    }
  }

  async status(runId: string, signal?: AbortSignal): Promise<CtxmuxAdapterRun> {
    try {
      const client = this.requireClient()
      return this.projectRun(signal ? await client.status(runId, { signal }) : await client.status(runId))
    } catch (error) {
      const translated = translateCtxmuxError(error)
      if (translated.code === 'CTXMUX_run_not_found' && this.attachments.get(runId)?.attachment === null) {
        this.attachments.delete(runId)
      }
      throw translated
    }
  }

  /** Private original-process environment; additive RunSpec overrides are not a complete snapshot. */
  async readRunEnvironment(runId: string, signal: AbortSignal): Promise<Readonly<Record<string, string>> | undefined> {
    const owner = this.requireClient(), run = await owner.status(runId)
    if (run.state.type !== 'running' || run.pid === null) return
    const env = await nativeProcessEnvironment(run.pid, signal)
    signal.throwIfAborted()
    const current = await owner.status(runId)
    if (current.state.type !== 'running' || current.pid !== run.pid) return
    return env
  }

  private launchCommand(input: { program: string; args: readonly string[]; env?: Readonly<Record<string, string>> }) {
    const env = { ...localProcessEnvironment(), ...input.env }
    // RunSpec.env is additive. The same-PID exec wrapper removes only absent host policy keys.
    const unsetArgs = missingHostEnvironmentKeys(env).flatMap(key => ['-u', key])
    return { program: '/usr/bin/env', args: [...unsetArgs, '--', input.program, ...input.args], env }
  }

  /** Original invocation inside this owner's same-PID environment-removal wrapper.
   * RunSpec stays authoritative and unchanged; Providers consume the CLI argv,
   * rather than mistaking this Core-owned launcher for a different executable.
   */
  originalInvocation(run: Pick<CtxmuxAdapterRun, 'program' | 'args'>): { program: string | null; args: readonly string[] } {
    if (run.program !== '/usr/bin/env') return { program: run.program, args: run.args }
    let offset = 0
    while (run.args[offset] === '-u' && typeof run.args[offset + 1] === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(run.args[offset + 1]!)) offset += 2
    if (run.args[offset] !== '--' || !run.args[offset + 1]) return { program: run.program, args: run.args }
    return { program: run.args[offset + 1]!, args: run.args.slice(offset + 2) }
  }

  /** Exact RunSpec identity used by the existing Start owner, without exposing environment values. */
  launchIdentity(input: { program: string; args: readonly string[]; env?: Readonly<Record<string, string>> }): { program: string; argsDigest: string } {
    const command = this.launchCommand(input)
    return { program: command.program, argsDigest: createHash('sha256').update(JSON.stringify(command.args)).digest('base64url') }
  }

  /** Materialize every Native request value once; the result is safe to retain privately. */
  prepareStart(input: {
    program: string; args: readonly string[]; cwd: string
    env?: Readonly<Record<string, string>>; cols?: number; rows?: number
  }): RunSpec {
    const command = this.launchCommand(input)
    const request = defineRun(command.program, {
      args: command.args, cwd: input.cwd, env: command.env,
      initialSize: { cols: input.cols ?? 80, rows: input.rows ?? 24 }
    })
    if (this.newRunReplyProfile === undefined) return request
    const terminal_replies = structuredClone(this.newRunReplyProfile)
    if (!isPreparedReplyProfile(terminal_replies)) throw new AgentMuxError(
      'The requested Native terminal reply profile is invalid.', 'INVALID_PREPARED_RUN')
    return { ...request, terminal_replies }
  }

  async start(input: {
    operationKey: string; program: string; args: readonly string[]; cwd: string
    env?: Readonly<Record<string, string>>; cols?: number; rows?: number
  }): Promise<CtxmuxAdapterRun> {
    return await this.startPrepared(this.prepareStart(input), input.operationKey)
  }

  /** Submit one frozen request; a source mismatch says nothing about an earlier same-key Start. */
  async startPrepared(request: RunSpec, operationKey: string, expected?: AgentMuxCreationRuntime): Promise<CtxmuxAdapterRun> {
    try {
      const client = this.requireClient()
      if (expected && (parseCreationRuntime(expected).runtimeId !== this.creationRuntimeIdentity().runtimeId ||
          request.env.AGENTMUX_LIFECYCLE_OPERATION_ID !== operationKey)) throw new AgentMuxError(
        'This dispatch did not reach its original prepared Runtime. The original operation remains unconfirmed.', 'PREPARED_START_RUNTIME_MISMATCH')
      if (request.terminal_replies !== undefined) {
        const required = typeof request.terminal_replies === 'string' ? 1 : NATIVE_TERMINAL_REPLY_VERSION
        if ((this.runtime?.capabilities[RUNTIME_CAPABILITY_NATIVE_TERMINAL_REPLIES] ?? 0) < required) throw new AgentMuxError(
          `The prepared launch requires Native terminal replies version ${required} on its original Runtime. Inspect the original operation.`,
          'PREPARED_START_PROFILE_UNCONFIRMED')
      }
      // Do not reacquire a connection after source validation or a durable preparation await.
      return this.projectRun(await client.start(request, createOperationKey(operationKey)))
    } catch (error) {
      throw translateCtxmuxError(error)
    }
  }

  /** A missing retained mapping is unknown, never proof that Start was not applied. */
  async inspectCreation(operationKey: string): Promise<CtxmuxAdapterRun | null> {
    const run = await this.originalCreationRun(operationKey)
    return run === null ? null : this.projectRun(run)
  }

  creationRuntimeIdentity(): AgentMuxCreationRuntime {
    const identity = this.identity()
    return { runtimeId: this.runtime!.runtimeId, instanceId: identity.daemonInstanceId,
      buildIdentity: identity.buildIdentity, protocolVersion: identity.protocolVersion }
  }

  /** Retire only an exact original key; retained Runs must match the whole frozen request. */
  async retirePreparedStart(request: RunSpec, operationKey: string, expected: AgentMuxCreationRuntime): Promise<
    { runtime: AgentMuxCreationRuntime } & ({ outcome: 'retired' } | { outcome: 'retained'; run: CtxmuxAdapterRun })> {
    if (parseCreationRuntime(expected).runtimeId !== this.creationRuntimeIdentity().runtimeId || request.env.AGENTMUX_LIFECYCLE_OPERATION_ID !== operationKey)
      throw new AgentMuxError('The original creation Runtime or prepared launch changed. Its Run was preserved.', 'TERMINAL_CREATION_RUNTIME_MISMATCH')
    try {
      const { runtime, retirement } = await this.requireClient().retireCreation(createOperationKey(operationKey))
      if (runtime.runtimeId !== expected.runtimeId)
        throw new AgentMuxError('The creation retirement came from another Runtime.', 'TERMINAL_CREATION_RUNTIME_MISMATCH')
      const identity = { runtimeId: runtime.runtimeId, instanceId: runtime.daemonInstanceId, buildIdentity: runtime.buildId, protocolVersion: runtime.protocolGeneration }
      if (retirement.outcome === 'retired') return { runtime: identity, outcome: 'retired' }
      if (!isDeepStrictEqual(retirement.run.spec, request)) throw new AgentMuxError(
        'The retained creation does not match its complete frozen launch. The Run was preserved.', 'TERMINAL_CREATION_UNCONFIRMED')
      return { runtime: identity, outcome: 'retained', run: this.projectRun(retirement.run) }
    } catch (error) { throw translateCtxmuxError(error) }
  }

  /** Private initial-owner seam. The caller supplies only a previously admitted key, not a launch. */
  async retireOriginalCreationKey(operationKey: string, expected: AgentMuxCreationRuntime): Promise<
    {runtime:AgentMuxCreationRuntime}&({outcome:'retired'}|{outcome:'retained';prepared:PreparedRun;run:CtxmuxAdapterRun})> {
    const client=this.requireClient(), source=this.creationRuntimeIdentity()
    if(!isDeepStrictEqual(parseCreationRuntime(expected),source)) throw new AgentMuxError('The selected retirement owner changed before dispatch.','TERMINAL_CREATION_RUNTIME_MISMATCH')
    try {
      const {runtime,retirement}=await client.retireCreation(createOperationKey(operationKey))
      if(runtime.runtimeId!==expected.runtimeId) throw new AgentMuxError('The retirement answers another persistent Runtime.','TERMINAL_CREATION_RUNTIME_MISMATCH')
      const identity={runtimeId:runtime.runtimeId,instanceId:runtime.daemonInstanceId,buildIdentity:runtime.buildId,protocolVersion:runtime.protocolGeneration}
      if(retirement.outcome==='retired') return {runtime:identity,outcome:'retired'}
      const {prepared}=decodePreparedRun({createOperationId:operationKey,workspacePath:retirement.run.spec?.cwd,launch:JSON.stringify({createOperationId:operationKey,request:retirement.run.spec})})
      return {runtime:identity,outcome:'retained',prepared,run:this.projectRun(retirement.run)}
    } catch(error) {throw translateCtxmuxError(error)}
  }

  /** Read an existing fence across owner replacement, without repeating the retirement action. */
  async observePreparedStartRetirement(operationKey: string, expected: AgentMuxCreationRuntime): Promise<{
    runtime: AgentMuxCreationRuntime; outcome: 'retired' | 'not_retired'
  }> {
    if (parseCreationRuntime(expected).runtimeId !== this.creationRuntimeIdentity().runtimeId)
      throw new AgentMuxError('The original creation belongs to another persistent Runtime.', 'TERMINAL_CREATION_RUNTIME_MISMATCH')
    try {
      const { runtime, observation } = await this.requireClient().observeCreationRetirement(createOperationKey(operationKey))
      if (runtime.runtimeId !== expected.runtimeId) throw new AgentMuxError('The creation fence came from another persistent Runtime.', 'TERMINAL_CREATION_RUNTIME_MISMATCH')
      return { runtime: { runtimeId: runtime.runtimeId, instanceId: runtime.daemonInstanceId, buildIdentity: runtime.buildId, protocolVersion: runtime.protocolGeneration }, outcome: observation.outcome }
    } catch (error) { throw translateCtxmuxError(error) }
  }

  private async originalCreationRun(operationKey: string): Promise<RunInfo | null> {
    try {
      const { observation } = await this.requireClient().observeCreation(createOperationKey(operationKey))
      return observation.outcome === 'retained' ? observation.run : null
    } catch (error) { throw translateCtxmuxError(error) }
  }

  /** Positive witness only: the serving Native retained this exact key and complete actual request.
   * This observation is not a claim that Core froze dispatch provenance before the old Start.
   */
  async inspectRetainedStart(operationKey: string): Promise<{
    runtime: AgentMuxCreationRuntime; prepared: PreparedRun; run: CtxmuxAdapterRun
  } | null> {
    try {
      const client = this.requireClient(), source = this.creationRuntimeIdentity()
      const { runtime, observation } = await client.observeCreation(createOperationKey(operationKey))
      if (runtime.runtimeId !== source.runtimeId) throw new AgentMuxError(
        'The retained creation observation came from another Runtime.', 'PREPARED_START_RUNTIME_MISMATCH')
      if (observation.outcome !== 'retained') return null
      const run = observation.run
      const { prepared } = decodePreparedRun({ createOperationId: operationKey, workspacePath: run.spec?.cwd,
        launch: JSON.stringify({ createOperationId: operationKey, request: run.spec }) })
      return { runtime: { runtimeId: runtime.runtimeId, instanceId: runtime.daemonInstanceId,
        buildIdentity: runtime.buildId, protocolVersion: runtime.protocolGeneration }, prepared, run: this.projectRun(run) }
    } catch (error) { throw translateCtxmuxError(error) }
  }

  /** Observe one frozen creation without ever submitting Start again. */
  async inspectPreparedStart(request: RunSpec, operationKey: string, runId?: string, expected?: AgentMuxCreationRuntime): Promise<CtxmuxAdapterRun | null> {
    if (request.env.AGENTMUX_LIFECYCLE_OPERATION_ID !== operationKey) throw new AgentMuxError(
      'The prepared Run has no original creation binding.', expected ? 'INVALID_PREPARED_RUN' : 'INVALID_TERMINAL_PREPARATION')
    try {
      // A frozen creation read carries its own persistent Runtime witness.
      // A cold inspector can read it without attaching or activating a daemon.
      const coldRead = !this.client && runId === undefined && expected !== undefined
      const client = coldRead ? new CtxmuxClient({ socketPath: this.socketPath }) : this.requireClient()
      if (expected && !coldRead && parseCreationRuntime(expected).runtimeId !== this.creationRuntimeIdentity().runtimeId) throw new AgentMuxError(
        'The original prepared Start belongs to another persistent Runtime.', 'PREPARED_START_RUNTIME_MISMATCH')
      if (runId !== undefined) {
        let run: RunInfo
        try { run = await client.status(runId) }
        catch (error) { if (translateCtxmuxError(error).code === 'CTXMUX_run_not_found') return null; throw error }
        if (run.id !== runId || run.spec?.env.AGENTMUX_LIFECYCLE_OPERATION_ID !== operationKey || !isDeepStrictEqual(run.spec, request))
          throw new AgentMuxError('The exact Run does not match the original complete prepared launch. The Run was preserved.', expected ? 'PREPARED_START_RUN_MISMATCH' : 'TERMINAL_PREPARATION_RUN_MISMATCH')
        return this.projectRun(run)
      }
      const { runtime, observation } = await client.observeCreation(createOperationKey(operationKey))
      if (expected && runtime.runtimeId !== expected.runtimeId) throw new AgentMuxError(
        'The prepared Start observation came from another persistent Runtime.', 'PREPARED_START_RUNTIME_MISMATCH')
      if (observation.outcome !== 'retained') return null
      const observed = observation.run
      if (!isDeepStrictEqual(observed.spec, request)) throw new AgentMuxError(
        'The original creation does not match its complete frozen launch. Preserve the operation without resending.',
        expected ? 'PREPARED_START_UNCONFIRMED' : 'TERMINAL_CREATION_UNCONFIRMED')
      return this.projectRun(observed)
    } catch (error) { throw translateCtxmuxError(error) }
  }

  async attach(
    runId: string,
    afterByte: number,
    beforeLive?: (snapshot: CtxmuxAdapterAttachment) => void,
    view: AgentMuxRunAttachmentRequest = 'raw',
    replace = false
  ): Promise<CtxmuxAdapterAttachment> {
    if (this.hasAttachment(runId) && !replace) {
      throw new AgentMuxError('This client already owns an Attachment for the Run.', 'ATTACHMENT_EXISTS')
    }
    const client = this.requireClient(), opening = Symbol(runId)
    this.attachmentOpenings.set(runId, opening)
    let attachment: Attachment | undefined
    try {
      attachment = await this.openAttachment(runId, afterByte, view)
      if (this.client !== client || this.attachmentOpenings.get(runId) !== opening) {
        throw new AgentMuxError('The original Attachment observation was superseded; its Run was retained.', 'CONTROL_CANCELLED')
      }
      const previous = this.attachments.get(runId)
      const seed = view === 'raw' && previous?.view === view && previous.attachment === null &&
        previous.unavailable && previous.publishedThroughByte === afterByte &&
        attachment.snapshot.replay.first_available_byte <= afterByte ? previous.decodeSeed : new Uint8Array()
      const decoder = new TextDecoder('utf-8', { ignoreBOM: afterByte - seed.byteLength > 0 })
      decoder.decode(seed, { stream: true })
      const snapshot = await this.projectAttachment(attachment.snapshot, afterByte, decoder, client)
      if (this.client !== client || this.attachmentOpenings.get(runId) !== opening) {
        throw new AgentMuxError('The original Attachment policy observation was superseded; its Run was retained.', 'CONTROL_CANCELLED')
      }
      // Record the offered snapshot before synchronous publication can lose the connection.
      // No second queue: the SDK attachment owns all bytes until its pump starts.
      const token = Symbol(runId)
      let nextSeed = seed
      if (view === 'raw') {
        for (const chunk of attachment.snapshot.replay.chunks) nextSeed = decodeSeed(nextSeed, chunk.data)
      }
      const representation = typeof view === 'string' ? view : 'terminal'
      const next = { attachment, token, view: representation, publishedThroughByte: snapshot.run.latestOutputBytes, decodeSeed: nextSeed }
      if (!replace) {
        this.attachments.set(runId, next)
        // pump first awaits its iterator. Synchronous validation/publication still precedes
        // live delivery, while a superseding opening cannot leave an installed, unpumped owner.
        void this.pump(runId, token, attachment, decoder)
      }
      try { beforeLive?.(snapshot) } catch (error) {
        if (this.attachments.get(runId)?.token === token) this.attachments.delete(runId)
        try { await attachment.detach() } catch (cleanupError) {
          attachment.close()
          throw new AggregateError([error, cleanupError], 'Run snapshot delivery and attachment cleanup failed.')
        }
        throw error
      }
      // Open and validate first: a failed refresh must leave the original live owner intact.
      if (this.client !== client || this.attachmentOpenings.get(runId) !== opening) {
        throw new AgentMuxError('The original Attachment observation changed during publication; its Run was retained.', 'CONTROL_CANCELLED')
      }
      if (replace && previous?.attachment && !previous.unavailable) {
        // This snapshot belongs to its new reader. The original pump still owns
        // ordered output, resize events and decoder carry for existing readers.
        // Replacing it at this snapshot's later cut would skip their queued bytes.
        if (attachment.snapshot.run.state.type !== 'running') attachment.close()
        else await attachment.detach()
        if (this.client !== client || this.attachmentOpenings.get(runId) !== opening ||
          this.attachments.get(runId) !== previous) throw new AgentMuxError(
          'The original Attachment observation changed while releasing its snapshot reader; its Run was retained.', 'CONTROL_CANCELLED')
        if (!previous.attachment || previous.unavailable) throw previous.unavailable ?? new AgentMuxError(
          'The original output observation ended while its snapshot reader was closing. Its Run is retained.', 'CTXMUX_ATTACHMENT_UNCONFIRMED')
        return snapshot
      }
      if (replace) {
        this.attachments.set(runId, next)
        void this.pump(runId, token, attachment, decoder)
      }
      if (previous?.attachment) {
        try { await previous.attachment.detach() } catch { previous.attachment.close() }
      }
      if (this.client !== client || this.attachmentOpenings.get(runId) !== opening) throw new AgentMuxError(
        'The original Attachment observation changed while releasing its predecessor; its Run was retained.', 'CONTROL_CANCELLED')
      if (previous?.unavailable && this.attachments.get(runId)?.attachment === attachment) this.eventListener?.({
        type: 'attachment-state', state: 'restored', runId, afterByte: snapshot.run.latestOutputBytes
      })
      return snapshot
    } catch (error) {
      if (attachment && this.attachments.get(runId)?.attachment !== attachment) attachment.close()
      if (this.client === client && error instanceof CtxmuxRuntimeIdentityMismatchError) this.eventListener?.({
        type: 'endpoint-unconfirmed', runId, error: translateCtxmuxError(error) })
      throw translateCtxmuxError(error)
    } finally {
      if (this.attachmentOpenings.get(runId) === opening) this.attachmentOpenings.delete(runId)
    }
  }

  hasAttachment(runId: string): boolean {
    return this.attachments.get(runId)?.attachment != null
  }

  async readOutputRange(runId: string, afterByte: number, throughByte: number): Promise<import('./types.js').AgentMuxRunReplayPage> {
    const client = this.requireClient()
    // Only an older owner without output.page needs the original transient raw Attachment.
    if ((this.runtime?.capabilities[RUNTIME_CAPABILITY_OUTPUT_PAGE] ?? 0) < 1) {
      const snapshot = await this.replay(runId, afterByte, 'raw')
      return rawReplayPage(snapshot, runId, afterByte, throughByte)
    }
    try {
      const page = await client.readOutputRange(runId, afterByte, throughByte)
      if (this.client !== client) throw new AgentMuxError('The original output reader changed.', 'CONTROL_CANCELLED')
      const gap = classifyReplayGap({ truncated: page.truncated, requestedAfterByte: afterByte, firstAvailableByte: page.first_available_byte })
      if (page.truncated && !gap) throw new AgentMuxError(
        'The original output interval is not confirmed. Retry at the same byte.', 'CTXMUX_UNAVAILABLE')
      const chunk = page.chunk
      return rawReplayPage({ source: 'output-page', run: { runId: page.id }, afterByte: page.after_byte, throughByte: page.through_byte, gap,
        replay: chunk ? [{ type: 'data', runId, startByte: chunk.start_byte, endByte: chunk.end_byte, dataBytes: chunk.data }] : []
      }, runId, afterByte, throughByte)
    } catch (error) { throw translateCtxmuxError(error) }
  }

  async replay(runId: string, afterByte: number, view: AgentMuxRunAttachmentRequest = 'raw'): Promise<CtxmuxAdapterAttachment> {
    let attachment: Attachment | null = null
    const client = this.requireClient()
    try {
      attachment = await this.openAttachment(runId, afterByte, view)
      const decoder = new TextDecoder()
      return await this.projectAttachment(attachment.snapshot, afterByte, decoder, client)
    } catch (error) {
      throw translateCtxmuxError(error)
    } finally {
      if (attachment) {
        if (attachment.snapshot.run.state.type !== 'running') {
          // Historical Runs may close the wire immediately after their
          // terminal event, so there is no live View left to acknowledge.
          attachment.close()
        } else {
          try {
            await attachment.detach()
          } catch (error) {
            attachment.close()
            let current: RunInfo
            try {
              current = await this.requireClient().status(runId)
            } catch {
              throw translateCtxmuxError(error)
            }
            if (current.state.type === 'running') throw translateCtxmuxError(error)
          }
        }
      }
    }
  }

  async observeOutput(
    runId: string,
    afterByte: number,
    listener: (event: CtxmuxAdapterObservationEvent) => void,
    view: AgentMuxRunAttachmentView = 'raw'
  ): Promise<CtxmuxAdapterOutputObservation> {
    let attachment: Attachment | null = null
    const client = this.requireClient()
    try {
      attachment = await this.openAttachment(runId, afterByte, view)
      const decoder = new TextDecoder()
      let closed = false
      const active = attachment
      const snapshot = active.snapshot
      const profile = nativeReplyProfile(snapshot.run)
      // replay 与 live 必须共用**同一个** decoder，且 replay 先喂：`decodeChunk` 用的是有状态的
      // 流式解码（`{ stream: true }`），一个多字节 UTF-8 字符被切在 replay 的最后一个 chunk 与第一个
      // live chunk 之间时，前半截留在 decoder 的内部状态里、由下一个（live）chunk 补齐。若给 live 与
      // replay 各建一个 decoder，那半个字符会永远补不齐，而 live decoder 从零把续字节当成新字符开头，
      // 接缝处解出替换字符 / 乱码。
      //
      // 承重的只有「同一个 decoder」这一条，**不含**这个 `.map` 与下面 IIFE 的先后。此处此前写着「故必须
      // 先决出 replay，再让 live 循环接着喂」，那是错的：把 `.map` 挪到 IIFE 下面实测 2/2 全绿。原因是
      // `for await` 一定先在迭代器的 `.next()` promise 上挂起、之后才跑循环体，所以 IIFE 之后的同步语句
      // 照样先执行完。真正的（更弱的）不变量是「replay 的 `.map` 必须是同步的，不许挪到某个 `await` 之后」
      // ——两种摆法都满足它。因此顺序无人守，不是缺口：没有能杀死它的变异。
      const projected = await this.projectAttachment(snapshot, afterByte, decoder, client)
      void (async () => {
        try {
          for await (const event of active.events()) {
            if (closed) return
            listener(this.translateLiveEvent(runId, decoder, event, profile))
          }
        } catch (error) {
          if (!closed) listener({ type: 'error', runId, error: translateCtxmuxError(error) })
        }
      })()
      return {
        ...projected,
        close: async () => {
          if (closed) return
          closed = true
          await active.detach()
        }
      }
    } catch (error) {
      if (attachment) await attachment.detach().catch(() => {})
      throw translateCtxmuxError(error)
    }
  }

  /** Observe only this Run's lifecycle from its known tail; output never enters a Core queue. */
  async observeLifecycle(run: CtxmuxAdapterRun, changed: (error?: AgentMuxError) => void): Promise<() => Promise<void>> {
    let attachment: Attachment
    try { attachment = await this.openAttachment(run.runId, run.latestOutputBytes, 'raw') }
    catch (error) { throw translateCtxmuxError(error) }
    let closed = false
    const close = async () => {
      if (closed) return
      closed = true
      // Ended streams have no live view to acknowledge. Closing only this observer never stops a Run.
      if (attachment.snapshot.run.state.type !== 'running') { attachment.close(); return }
      try { await attachment.detach() } catch { attachment.close() }
    }
    if (attachment.snapshot.run.state.type !== 'running') { changed(); await close(); return close }
    void (async () => {
      let failure: AgentMuxError | undefined, ended = false
      try {
        for await (const event of attachment.events()) {
          if (closed) return
          if (event.type === 'exited' || event.type === 'interrupted') { ended = true; return }
        }
      } catch (error) { failure = translateCtxmuxError(error) }
      finally {
        if (!closed) {
          changed(failure ?? (ended ? undefined : new AgentMuxError('Original lifecycle observation ended without a terminal fact.', 'CTXMUX_LIFECYCLE_OBSERVATION_UNCONFIRMED')))
          await close()
        }
      }
    })()
    return close
  }

  private async openAttachment(runId: string, afterByte: number, view: AgentMuxRunAttachmentRequest): Promise<Attachment> {
    const client = this.requireClient()
    if (typeof view !== 'string') {
      if (afterByte !== 0) throw new AgentMuxError('A terminal read position supplies its own output cursor.', 'INVALID_CONTROL_REQUEST')
      const position = view.position
      return await client.attachTerminalRead(runId, position ? {
        seed_id: position.seedId, through_byte: position.throughByte, resize_revision: position.resizeRevision
      } : undefined)
    }
    return view === 'terminal' ? await client.attachTerminal(runId, afterByte) : await client.attach(runId, afterByte)
  }

  private async projectAttachment(snapshot: AttachedSnapshot, afterByte: number, decoder: TextDecoder, client: CtxmuxClient): Promise<CtxmuxAdapterAttachment> {
    const source = snapshot.terminal
    let historyPolicy: import('./types.js').AgentMuxTerminalCheckpoint['historyPolicy'] = {
      status: 'unavailable', message: 'The original Runtime history policy has not been observed.'
    }
    if (source.type === 'basic_vt') {
      const controller = new AbortController()
      this.connectionObservations.add(controller)
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(DAEMON_CONNECT_OBSERVATION_MS)])
      try {
        const observation = await client.observeStorage(snapshot.run.id, { signal })
        if (this.client !== client || observation.observation.run_id !== snapshot.run.id) throw new AgentMuxError(
          'History policy did not confirm the original Runtime and Run.', 'CONTROL_PROTOCOL_ERROR')
        historyPolicy = { status: 'observed', scrollbackRows: observation.observation.policy.terminal_history_rows }
      } catch (error) {
        historyPolicy = { status: 'unavailable', message: error instanceof Error ? error.message : String(error) }
      } finally { this.connectionObservations.delete(controller) }
    }
    const position = source.type === 'basic_vt' ? source.checkpoint.read_position : undefined
    const terminal: AgentMuxTerminalContinuation = source.type === 'basic_vt'
      ? {
          type: 'basic-vt',
          checkpoint: {
            runId: source.checkpoint.run_id,
            throughByte: source.checkpoint.through_byte,
            resizeRevision: source.checkpoint.resize_revision,
            size: source.checkpoint.size,
            restoreSize: source.checkpoint.restore_size,
            restoreScrollbackRows: source.checkpoint.restore_scrollback_rows,
            resizeAfterRestoreBytes: source.checkpoint.resize_after_restore_bytes,
            ...(position ? { readPosition: {
              seedId: position.seed_id, throughByte: position.through_byte, resizeRevision: position.resize_revision
            } } : {}),
            historyPolicy
          },
          restoreBytes: snapshot.terminal_restore,
          resizes: source.resizes.map((resize) => ({
            throughByte: resize.through_byte, resizeRevision: resize.resize_revision, size: resize.size
          }))
        }
      : source.type === 'not_requested' ? { type: 'not-requested' } : source
    return {
      run: this.projectRun(snapshot.run),
      replay: snapshot.replay.chunks.map((chunk) => decodeChunk(snapshot.run.id, decoder, chunk)),
      terminal,
      resizeRevision: snapshot.resize_revision,
      gap: classifyReplayGap({
        truncated: snapshot.replay.truncated,
        requestedAfterByte: terminal.type === 'basic-vt' ? terminal.checkpoint.throughByte : afterByte,
        firstAvailableByte: snapshot.replay.first_available_byte
      })
    }
  }

  async detach(runId: string): Promise<void> {
    this.attachmentOpenings.delete(runId)
    const live = this.attachments.get(runId)
    if (!live) return
    this.attachments.delete(runId)
    if (!live.attachment) return
    try {
      await live.attachment.detach()
    } catch (error) {
      live.attachment.close()
      throw translateCtxmuxError(error)
    }
  }

  /** Input lifetime is independent from output attachment visibility or failure. */
  private closeInputChannels(): void {
    for (const owner of this.inputChannels.values()) owner.channel?.close()
    this.inputChannels.clear()
  }

  async openInput(runId: string): Promise<CtxmuxAdapterInputChannel> {
    const previous = this.inputChannels.get(runId)
    if (previous) return await previous.opening
    const client = this.requireClient(), epoch = this.connectionEpoch
    const owner: InputChannelOpening = { opening: Promise.resolve().then(async () => {
      let channel: InputChannel | undefined
      const current = () => {
        if (this.client !== client || this.connectionEpoch !== epoch || this.inputChannels.get(runId) !== owner) {
          throw new AgentMuxError('The original input connection ended before dispatch.', 'CTXMUX_DISCONNECTED', 'not_applied')
        }
      }
      try {
        channel = await client.openInput(runId)
        current()
        owner.channel = channel
        const original = channel
        const run = Object.freeze(this.projectRun(original.snapshot))
        void original.closed.then(() => {
          if (this.inputChannels.get(runId) === owner) this.inputChannels.delete(runId)
          delete owner.channel
        })
        return {
          run,
          waitWritable: async (byteLength: number, signal?: AbortSignal) => {
            current()
            try { await original.waitWritable(byteLength, signal) }
            catch (error) { throw translateCtxmuxError(error) }
            current()
          },
          input: (data: AgentMuxRunInputData) => {
            current()
            // The SDK enqueues the frame synchronously. Do not await an earlier
            // receipt here or borrow an output reader's control lifetime.
            return original.input(data).then(accepted => ({ appliedByteRange: {
              startByte: accepted.receipt.range.start_byte,
              endByte: accepted.receipt.range.end_byte
            } }), error => { throw translateCtxmuxError(error) })
          }
        }
      } catch (error) {
        channel?.close()
        if (this.inputChannels.get(runId) === owner) this.inputChannels.delete(runId)
        throw translateCtxmuxError(error)
      }
    }) }
    this.inputChannels.set(runId, owner)
    return await owner.opening
  }

  async input(
    runId: string,
    operation: CtxmuxAdapterInputOperation
  ): Promise<{
    run: CtxmuxAdapterRun
    appliedByteRange: { startByte: number; endByte: number }
  }> {
    const recoverable = {
      daemonInstance: operation.ownerInstanceId,
      operationKey: operation.operationId,
      runId,
      expectedByte: operation.expectedByte,
      cursorPolicy: operation.cursorPolicy ?? DEFAULT_CTXMUX_INPUT_CURSOR_POLICY,
      data: operation.data
    }
    try {
      const accepted = await this.requireClient().recoverableInput(recoverable)
      return {
        run: this.projectRun(accepted.run),
        appliedByteRange: {
          startByte: accepted.receipt.start_byte,
          endByte: accepted.receipt.end_byte
        }
      }
    } catch (error) {
      throw translateCtxmuxError(error)
    }
  }

  async observeInputReceipt(runId: string, operation: Omit<CtxmuxAdapterInputOperation, 'data'>, signal?: AbortSignal): Promise<{
    startByte: number; endByte: number
  } | null> {
    // Inspect only the existing socket. This operation does not activate Native.
    const client = this.client ?? new CtxmuxClient({ socketPath: this.socketPath })
    try {
      const outcome = await client.observeInputReceipt({
        daemonInstance: operation.ownerInstanceId,
        operationKey: operation.operationId,
        runId,
        expectedByte: operation.expectedByte
      }, signal ? { signal } : {})
      return outcome.state === 'applied' ? { startByte: outcome.range.start_byte, endByte: outcome.range.end_byte } : null
    } catch (error) { throw translateCtxmuxError(error) }
  }

  async resize(runId: string, cols: number, rows: number): Promise<{ run: CtxmuxAdapterRun; cols: number; rows: number }> {
    try {
      const accepted = await this.requireClient().resize(runId, { cols, rows })
      // `applied_size` is the size the PTY confirmed for THIS command, and the snapshot beside it was
      // taken strictly after that value was committed (both go through the one native-control mutex on
      // the one thread), so `accepted.run.current_size` already carries it. Report `applied_size` as the
      // command's own answer and let `projectRun` read the snapshot — they agree by construction.
      const applied = accepted.receipt.applied_size
      return {
        run: this.projectRun(accepted.run),
        cols: applied.cols,
        rows: applied.rows
      }
    } catch (error) {
      throw translateCtxmuxError(error)
    }
  }

  async interrupt(runId: string): Promise<{ runId: string; signal: 'SIGINT' }> {
    try {
      const accepted = await this.requireClient().interrupt(runId)
      if (accepted.run.id !== runId || accepted.receipt.signal !== 'interrupt') throw new AgentMuxError('The Native Interrupt receipt belongs to another Run or signal.', 'CONTROL_PROTOCOL_ERROR')
      return { runId: accepted.run.id, signal: 'SIGINT' }
    } catch (error) {
      throw translateCtxmuxError(error)
    }
  }

  async prepareStop(runId: string, operationKey?: string): Promise<CtxmuxAdapterStopOperation> {
    if (this.runtime === null) {
      throw new AgentMuxError('AgentMux client is not connected.', 'CTXMUX_DISCONNECTED')
    }
    return {
      daemonInstance: this.runtime.daemonInstanceId,
      operationKey: operationKey ?? mintObjectId(),
      runId
    }
  }

  async remove(runId: string): Promise<void> {
    try { await this.requireClient().remove(runId) }
    catch (error) { throw translateCtxmuxError(error) }
  }

  /** Returns the Runtime's own receipt for how the Run reached quiescence. */
  async stop(operation: CtxmuxAdapterStopOperation): Promise<{ disposition: 'graceful' | 'forced'; run: CtxmuxAdapterRun }> {
    try {
      // The recoverable control receipt already identifies the original Run.
      // Opening an Attachment here would download its entire retained output.
      const { run, receipt } = await this.requireClient().stop(operation as RecoverableStopOperation)
      if (run.id !== operation.runId) throw new AgentMuxError('The Native Stop receipt belongs to another original Run.', 'CONTROL_PROTOCOL_ERROR')
      return { disposition: receipt.disposition, run: this.projectRun(run) }
    } catch (error) {
      throw translateCtxmuxError(error)
    }
  }

  private requireClient(): CtxmuxClient {
    if (this.client === null) {
      throw new AgentMuxError('AgentMux client is not connected.', 'CTXMUX_DISCONNECTED')
    }
    return this.client
  }

  private async pump(
    runId: string,
    token: symbol,
    attachment: Attachment,
    decoder: TextDecoder
  ): Promise<void> {
    const sourceClient = this.client
    const profile = nativeReplyProfile(attachment.snapshot.run)
    let failure: AgentMuxError | undefined
    let sawTerminalEvent = false
    try {
      for await (const event of attachment.events()) {
        if (this.attachments.get(runId)?.token !== token) return
        if (event.type === 'exited' || event.type === 'interrupted') sawTerminalEvent = true
        // Record the delivered range before synchronous callbacks can reset/replace this owner.
        if (event.type === 'output') {
          const current = this.attachments.get(runId)
          if (current?.token === token) {
            current.publishedThroughByte = event.chunk.end_byte
            if (current.view === 'raw') current.decodeSeed = decodeSeed(current.decodeSeed, event.chunk.data)
          }
        }
        this.emitRunEvent(runId, decoder, event, profile)
      }
    } catch (error) {
      failure = translateCtxmuxError(error)
    } finally {
      const stillOwned = this.attachments.get(runId)?.token === token
      const end = classifyStreamEnd({ sawTerminalEvent, stillOwned })
      if (end === 'observation-unavailable') {
        const current = this.attachments.get(runId)!
        current.attachment = null
        current.unavailable = failure ?? new AgentMuxError('This output observation ended without a terminal Run fact.', 'CTXMUX_ATTACHMENT_UNCONFIRMED')
        attachment.close()
        const opening = this.attachmentOpenings.get(runId)
        this.eventListener?.({ type: 'attachment-state', state: 'unavailable', runId,
          afterByte: current.publishedThroughByte, error: current.unavailable })
        if (this.client === sourceClient && this.attachments.get(runId) === current &&
          this.attachmentOpenings.get(runId) === opening) this.eventListener?.({ type: 'endpoint-unconfirmed', runId, error: current.unavailable })
      } else if (stillOwned) {
        this.attachments.delete(runId)
      }
    }
  }

  private translateLiveEvent(
    runId: string,
    decoder: TextDecoder,
    event: AttachmentEvent,
    profile?: AgentMuxTerminalReplyProfile
  ): CtxmuxAdapterObservationEvent {
    const eventType = event.type
    const resized = liveResizedSize(event)
    if (resized && event.type === 'resized') {
      return { type: 'resized', runId, cols: resized.cols, rows: resized.rows,
        throughByte: event.through_byte, resizeRevision: event.resize_revision }
    }
    if (event.type === 'resized') {
      // `size` is a required field since protocol 16, so reaching here means it carried a size that is
      // not a usable grid (non-integer, zero or negative). Refuse it rather than record it: this value
      // feeds the strict screen comparison, where a wrong grid is silent non-submission.
      return {
        type: 'error',
        runId,
        error: new AgentMuxError(
          'A native AgentMux Run received a resized event whose size is not a usable terminal grid.',
          'CTXMUX_EVENT_INVALID'
        )
      }
    }
    if (event.type === 'output') {
      const data = decodeChunk(runId, decoder, event.chunk)
      if (profile) {
        // The matching SDK validates any provided positions against these original bytes.
        const cancelBytes = event.terminal_reply_projection?.cancel_bytes
        data.terminalReplies = { profile, queryEndBytes: event.terminal_query_end_bytes ?? null,
          ...(cancelBytes?.length ? { cancelBytes } : {}) }
      }
      return data
    }
    if (event.type === 'service_changed') {
      return { type: 'service', runId, nativeService: projectNativeService(event.service), observedAt: Date.now() }
    }
    if (event.type === 'gap') {
      return { type: 'gap', runId, latestOutputBytes: event.latest_output_bytes, ...projectGap(event) }
    }
    if (event.type === 'tmux' || event.type === 'observation_discontinuity') {
      return {
        type: 'error',
        runId,
        error: new AgentMuxError(
          `A native AgentMux Run received an unexpected ${eventType} event.`,
          'CTXMUX_EVENT_INVALID'
        )
      }
    }
    if (event.type === 'exited' || event.type === 'interrupted') return {
      type: 'exit',
      runId,
      state: event.type === 'exited'
        ? event.state
        : { type: 'interrupted', reason: event.reason },
      observedAt: Date.now()
    }
    const unexpected: never = event
    return { type: 'error', runId,
      error: new AgentMuxError(`Unexpected native Run event: ${eventType} (${String(unexpected)})`, 'CTXMUX_EVENT_INVALID') }
  }

  private emitRunEvent(runId: string, decoder: TextDecoder, event: AttachmentEvent, profile?: AgentMuxTerminalReplyProfile): void {
    const translated = this.translateLiveEvent(runId, decoder, event, profile)
    if (translated.type === 'error') {
      this.errorListener?.(translated.error, runId)
      return
    }
    this.eventListener?.(translated)
  }
}
