import { fixtureEpoch as reshapeFixtureEpoch } from '../helpers/fixture-epoch.mjs'
import { tmpdir as fixtureTmpdir } from 'node:os'
import { join as fixtureJoin, sep as fixtureSep } from 'node:path'
const fixturePath = relative => { const temporary = relative.replace(/^(?:private\/)?tmp\//u, ''); return (temporary === relative ? fixtureJoin(fixtureTmpdir(), 'agentmux-fixtures') : fixtureTmpdir()) + fixtureSep + temporary.replaceAll('/', fixtureSep) }
import assert from 'node:assert/strict'
import { composeAgentResumePrompt } from '@agentmux/core/agent-outbound-message'
import { parseAgentMuxMessagePrefix, renderHumanMessage } from '@agentmux/core/agent-message-render'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { readFileSync, realpathSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { startPackedPublicControl, exercisePackedPublicControl, rawControlReceipt } from './packed-public-rpc.mjs'
import {
  agentPromptCondition,
  agentInteractionActiveRequest,
  agentInteractionResponseUnavailableReason,
  AgentMuxFileAgentSessionStore,
  connectLocalAgentMux,
  connectSshAgentMux,
  connectAgentMuxRpc
} from '@agentmux/core'
import {
  resolveAgentMuxRegion
} from '@agentmux/core/control'
import { normalizeAgentTimelineMutation } from '@agentmux/core/timeline'

const execFileAsync = promisify(execFile)

// 打进包里的 CLI 版本号唯一真相是**已安装的** @agentmux/core/package.json 的 `version`——不是本仓源码，
// 而是这个消费者 node_modules 里那一份。这里从已解析的入口向上走到它的 package.json 读出来，作为
// `amux --version` 应当报告的期望值；绝不再写死一份 `0.1.0`。`@agentmux/core` 有 `exports` 且没有
// 暴露 `./package.json` 子路径，直接 import 会 ERR_PACKAGE_PATH_NOT_EXPORTED，所以从 `.` 入口的真实
// 位置向上找包根。控制夹具（ctxmux-terminal-control.mjs）真的 exec 了同一个已安装 CLI 的 `--version`，
// 于是这条把「安装出去的 CLI 报告的版本」钉成「安装出去的包声明的版本」——bump 包版本两边一起动，
// 把源码改回硬编码就会与声明分叉。
const installedCoreVersion = (() => {
  let directory = dirname(fileURLToPath(import.meta.resolve('@agentmux/core')))
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
      if (manifest.name === '@agentmux/core') return manifest.version
    } catch {}
    const parent = dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  throw new Error('packed-consumer 无法定位已安装的 @agentmux/core/package.json')
})()
assert.equal(typeof installedCoreVersion, 'string')
assert.ok(installedCoreVersion.length > 0)

const controlFixture = process.env.AGENTMUX_CONTROL_FIXTURE
const stubbornFixture = process.env.AGENTMUX_STUBBORN_FIXTURE
const fakeCodex = process.env.AGENTMUX_FAKE_CODEX
const agentmuxCli = process.env.AGENTMUX_CLI_PATH
const lifecycleCrashFixture = process.env.AGENTMUX_LIFECYCLE_CRASH_FIXTURE
const promptCrashFixture = process.env.AGENTMUX_PROMPT_CRASH_FIXTURE
const interactionCrashFixture = process.env.AGENTMUX_INTERACTION_CRASH_FIXTURE
assert.ok(
  controlFixture && stubbornFixture && fakeCodex && agentmuxCli &&
  lifecycleCrashFixture && promptCrashFixture && interactionCrashFixture
)

const ownedChildren = new Set()
function spawnOwned(...args) {
  const child = spawn(...args)
  ownedChildren.add(child)
  child.once('exit', () => ownedChildren.delete(child))
  return child
}
process.once('exit', () => {
  for (const child of ownedChildren) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
})
assert.deepEqual(
  resolveAgentMuxRegion(
    [{
      tabId: 'packed-agent-tab',
      regionId: 'packed-agent-region',
      kind: 'agent',
      agentSessionId: 'packed-agent',
      providerId: 'codex',
      executorId: 'codex',
      workspaceId: 'packed-workspace',
    }],
    { kind: 'agent-session', agentSessionId: 'packed-agent' }
  ),
  {
    tabId: 'packed-agent-tab',
    regionId: 'packed-agent-region',
    kind: 'agent',
    agentSessionId: 'packed-agent',
    providerId: 'codex',
    executorId: 'codex',
    workspaceId: 'packed-workspace',
  }
)
assert.throws(
  () => normalizeAgentTimelineMutation({
    type: 'update',
    agentSessionId: 'packed-agent',
    itemId: 'assistant-1',
    updatedAt: reshapeFixtureEpoch(0, 0, 1),
    contentDelta: 'legacy delta'
  }),
  (error) => error?.code === 'INVALID_AGENT_TIMELINE'
)

/**
 * 等某个条件成立。
 *
 * **没有挂钟预算。** 全部 54 处调用都是"等一件会到的事"，没有一处用超时表达"这件事不该发生"
 * （若要那样断言，写法是等对立事件成立，而不是等一个预算烧完）。上界由外层持有：跑这个脚本的
 * 那条 it 声明了 240 秒。
 *
 * 原先是 8 秒。它在机器被压满时先于外层触发，把"慢"报成"没发生"——这就是 test:native 那个负载相关
 * flake 的真正位点。实测 ：负载 ~120 时同机解一个 84KB tarball 花了 3 分 42 秒挂钟、
 * 只用 0.01 秒 CPU（纯调度饥饿）；负载 ~15 时这条 8 秒预算 3 次里红 2 次。
 *
 * 两个预算守同一件事时，短的那个只贡献假阴性。
 *
 * `description` 保留，且**改成真卡住时唯一能读到的线索**：外层期限到了只会杀掉整个脚本，不会说它
 * 停在 54 个等待里的哪一个。所以每隔一段就把当前在等什么打到 stderr——诊断价值正是原先那条错误
 * 消息提供的东西，不该跟着预算一起删掉。
 */
async function waitFor(description, predicate) {
  const started = Date.now()
  let announced = 0
  for (;;) {
    const result = await predicate()
    if (result) return result
    const waited = Date.now() - started
    if (waited >= (announced + 1) * 10_000) {
      announced = Math.floor(waited / 10_000)
      process.stderr.write(`[packed-consumer] still waiting for ${description} (${Math.round(waited / 1000)}s)\n`)
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/**
 * Reattach 一个 Agent，并把它 replay 出来的字节合进这个 client 的事件数组。
 *
 * **必须合流，不能只等 `terminal-output` 事件。** `attach` 把 attach **之前**的输出放进
 * `snapshot.replay`，只把之后的喂给推流；于是同一段字节要么是 replay 要么是事件，绝不两者都是。
 * 而 Agent 的握手（`ensureTerminalHandshake`）自己 attach 一次、在 `finally` 里 detach——attach 是
 * 排他的（第二次会 `ATTACHMENT_EXISTS`），所以它必须放手。那次 detach 与这里 reattach 之间就有一段
 * **没有任何监听者**的窗口，落在窗口里的输出此后只能以 replay 形式出现。
 *
 * 实测：在 `handshake race controlled composer pending` 之前插 3 秒延迟，让假 CLI 有
 * 充足时间在窗口里写完 `codex-controlled-ready-pending`，那条等待就从 1/3 概率永等变成 100% 永等。
 * 这不是负载 flake——负载只决定谁先跑完那一步，判据本身漏了半条流。
 *
 * 产品侧两个消费者都做了合流：Desktop 把 `replay` 交给 renderer 与实时事件拼接，CLI 走
 * `OrderedSessionOutputFollow`。只有这个 fixture 少了这一步，于是它测出的"输出"比任何真实消费者
 * 看到的都少。合流放在 `await` 之后同步 push，因此排在推流的实时事件之前——正是字节的真实次序。
 */
async function reattachAgentWithReplay(client, agentSessionId, events, afterByte = 0) {
  const { attachment } = await client.reattachAgent(agentSessionId, afterByte)
  appendReplay(events, attachment)
  return attachment
}

function appendReplay(events, attachment) {
  for (const event of attachment.replay) {
    events.push({ type: 'terminal-output', run: { runId: event.runId }, data: event.data })
  }
}

function output(events, runId) {
  return events
    .filter((event) => event.type === 'terminal-output' && event.run.runId === runId)
    .map((event) => event.data)
    .join('')
}

// A composer frame observes rendering; it does not confirm a previous native turn.
async function assertUnconfirmedTurnKeepsInput(client, session, operationId, prompt) {
  const before = await client.statusAgent(session.agentSessionId)
  const beforeTimeline = await client.sessionTimeline(session.agentSessionId)
  const condition = agentPromptCondition(client.agentSession(session.agentSessionId))
  await assert.rejects(client.submitAgentPrompt({
    ...condition, agentSessionId: session.agentSessionId, operationId, prompt
  }), (error) => {
    assert.equal(error?.code, 'AGENT_TURN_END_UNCONFIRMED')
    assert.equal((error?.detail ?? '').includes(prompt), false)
    return true
  })
  const after = await client.statusAgent(session.agentSessionId)
  assert.equal(after.run.runId, before.run.runId)
  assert.equal(after.run.pid, before.run.pid)
  assert.equal(after.run.state, 'running')
  assert.equal(after.run.acceptedInputBytes, before.run.acceptedInputBytes)
  assert.deepEqual((await client.sessionTimeline(session.agentSessionId)).items, beforeTimeline.items)
}

// Hold the public Store scope after genuine Native delivery, before its lock is released.
// The contender must see live ownership; retrying its unchanged intent later tests the predecessor.
async function competeDuringHeldPromptScope(store, submitOwner, submitContender) {
  const original = store.withPromptSubmission.bind(store)
  let entered, release
  const held = new Promise(resolve => { entered = resolve })
  const released = new Promise(resolve => { release = resolve })
  store.withPromptSubmission = (id, operation) => original(id, async () => {
    const result = await operation()
    entered()
    await released
    return result
  })
  const ownerResult = submitOwner().then(value => ({ status: 'fulfilled', value }), reason => ({ status: 'rejected', reason }))
  let contenderResult
  try {
    await Promise.race([held, ownerResult.then(result => { throw result.reason ?? new Error('Prompt scope settled before its ownership barrier') })])
    ;[contenderResult] = await Promise.allSettled([submitContender()])
  } finally {
    release()
    store.withPromptSubmission = original
  }
  return [await ownerResult, contenderResult]
}

async function assertFrozenPromptKeepsInput(client, session, input) {
  const before = await client.statusAgent(session.agentSessionId)
  const beforeMessages = (await client.sessionTimeline(session.agentSessionId)).items.filter(item => item.kind === 'user_message')
  await assert.rejects(client.submitAgentPrompt(input), error => {
    assert.equal(error?.code, 'AGENT_PROMPT_CONDITION_CHANGED')
    assert.deepEqual(error.controlFailure, { disposition: 'not_applied', confirmedInputBytes: 0 })
    return true
  })
  const after = await client.statusAgent(session.agentSessionId)
  assert.equal(after.run.runId, before.run.runId)
  assert.equal(after.run.pid, before.run.pid)
  assert.equal(after.run.state, 'running')
  assert.equal(after.run.acceptedInputBytes, before.run.acceptedInputBytes)
  assert.deepEqual((await client.sessionTimeline(session.agentSessionId)).items.filter(item => item.kind === 'user_message'), beforeMessages)
}

// The provider sends one bracketed paste followed by one submit byte.
function codexPayloadBytes(prompt) {
  return Buffer.byteLength(`\u001b[200~${prompt}\u001b[201~`)
}

function assertTerminalPhases(submission, operationId, plan, startByte) {
  const payloadEnd = startByte + Buffer.byteLength(plan.payload)
  const submitEnd = payloadEnd + Buffer.byteLength(plan.submit)
  assert.equal(submission.submissionId, operationId)
  assert.ok(submission.payload.operationId && submission.submit.operationId)
  assert.notEqual(submission.payload.operationId, submission.submit.operationId)
  assert.equal(submission.payload.acknowledged, true)
  assert.deepEqual(submission.payload.inputByteRange, { startByte, endByte: payloadEnd })
  assert.equal(submission.submit.acknowledged, true)
  assert.deepEqual(submission.submit.inputByteRange, { startByte: payloadEnd, endByte: submitEnd })
  return submitEnd
}

async function assertUnverifiedTerminalSubmission(client, session, operationId, prompt) {
  const before = await client.statusAgent(session.agentSessionId)
  const plan = client.providers.get('codex').planPromptInput(prompt)
  assert.equal(plan.kind, 'render-then-submit')
  await client.submitAgentPrompt({
    ...agentPromptCondition(client.agentSession(session.agentSessionId)),
    agentSessionId: session.agentSessionId, operationId, prompt
  })
  const after = await client.statusAgent(session.agentSessionId)
  assert.equal(after.run.runId, before.run.runId)
  assert.equal(after.run.pid, before.run.pid)
  assert.equal(after.run.state, 'running')

  const persisted = (await new AgentMuxFileAgentSessionStore().load()).find(item => item.agentSessionId === session.agentSessionId)
  assert.deepEqual(persisted.run, session.run)
  const submission = persisted.terminalPromptSubmission
  assert.equal(after.run.acceptedInputBytes, assertTerminalPhases(submission, operationId, plan, before.run.acceptedInputBytes))
  const original = await client.inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: session.agentSessionId,
    expectedRun: session.run, submissionId: operationId })
  assert.deepEqual(original?.run, session.run)
  assert.deepEqual(original?.terminalPromptSubmission, submission)
  const delivery = persisted.terminalPromptDelivery
  assert.equal(delivery.state, 'unverified')
  assert.equal(delivery.mode, 'degraded')
  assert.equal(delivery.reason, 'prompt-render-timeout')
  assert.equal(delivery.submissionId, operationId)
  assert.deepEqual(delivery.run, session.run)
}

async function assertMissingComposerDoesNotBlockHealthyRuns() {
  const client = await connectLocalAgentMux()
  const events = [], sessions = []
  client.onEvent(event => events.push(event))
  try {
    // Hook ingress has one semantic owner. Create distinct Runs through that owner,
    // then observe their independent render waits concurrently.
    for (const mode of ['after', 'after-assistant']) {
      const session = await client.createAgent({
        agentSessionId: `codex-unverified-${mode}`,
        createOperationId: `packed-unverified-${mode}-create`,
        providerId: 'codex', executorId: 'codex', workspacePath: process.cwd(),
        commandOverride: fakeCodex, env: { AGENTMUX_FAKE_READY_MODE: mode }
      })
      sessions.push(session)
      await reattachAgentWithReplay(client, session.agentSessionId, events)
      await waitFor(`controlled composer withheld after the Stop callback (${mode})`, () =>
        output(events, session.run.runId).includes('codex-controlled-ready-pending'))
      const observed = await client.refreshAgentSession(session.agentSessionId, session.run)
      assert.equal(observed.terminalPromptReadiness?.source, 'initial-composer')
      assert.equal(observed.terminalPromptReadiness?.readyThroughByte, undefined)
      assert.notEqual(observed.hookReceipt?.lifecycleEvent, 'turn-end')
    }
    const submissions = await Promise.allSettled(sessions.map(async session => {
      const prompt = `native-input-without-composer-${session.agentSessionId}`
      const operationId = `packed-${session.agentSessionId}-submit`
      await assertUnverifiedTerminalSubmission(client, session, operationId, prompt)
    }))
    assert.equal(submissions.length, 2)
    for (const submission of submissions) {
      assert.equal(submission.status, 'fulfilled', submission.status === 'rejected' ? String(submission.reason?.stack ?? submission.reason) : undefined)
    }
    const reconnected = await connectLocalAgentMux()
    try {
      for (const session of sessions) {
        const persisted = (await new AgentMuxFileAgentSessionStore().load()).find(item => item.agentSessionId === session.agentSessionId)
        assert.deepEqual(reconnected.agentSession(session.agentSessionId).terminalPromptDelivery, persisted.terminalPromptDelivery)
        assert.equal((await reconnected.statusAgent(session.agentSessionId)).run.runId, session.run.runId)
      }
    } finally { await reconnected.dispose() }
  } finally {
    const stopped = await Promise.allSettled(sessions.map(session => client.stopAgent(session.agentSessionId, session.run)))
    await client.dispose()
    for (const result of stopped) {
      assert.equal(result.status, 'fulfilled', result.status === 'rejected' ? String(result.reason?.stack ?? result.reason) : undefined)
    }
  }
}

async function processIsGone(pid) {
  try {
    process.kill(pid, 0)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ESRCH') return true
    throw error
  }
  return false
}

async function firstJsonLine(child, description) {
  let timer
  // worker 用 stdio ['ignore','pipe','pipe'] 起，但 stderr 从没人读——它一崩，死因就整个消失，
  // 只剩 "Child exited before reporting its lifecycle checkpoint."，指不到任何一行代码。
  // 边收边攒，失败时原样附上。
  let stderr = ''
  child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8') })
  const withStderr = (message) => {
    const trailing = stderr.trim()
    return new Error(trailing ? `${message}\n--- ${description} stderr ---\n${trailing}` : message)
  }
  try {
    return await Promise.race([
      (async () => {
        let buffer = ''
        for await (const chunk of child.stdout) {
          buffer += chunk.toString('utf8')
          const newline = buffer.indexOf('\n')
          if (newline >= 0) return JSON.parse(buffer.slice(0, newline))
        }
        throw withStderr(`Child exited before reporting its ${description} lifecycle checkpoint.`)
      })(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
          reject(withStderr(`Timed out waiting for ${description} lifecycle checkpoint.`))
        }, 5_000)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

process.env.AGENTMUX_TEST_CURRENT_ENV = 'before-daemon'
process.env.AGENTMUX_TEST_EXPLICIT_ENV = 'inherited'
let first = await connectLocalAgentMux()
assert.deepEqual(await first.listRuns(), [])
const ownerInstanceId = first.runtimeIdentity().instanceId
const firstEvents = []
first.onEvent((event) => firstEvents.push(event))
process.env.AGENTMUX_TEST_CURRENT_ENV = 'after-daemon'
const { runId } = await first.createTerminal({
  workspacePath: process.cwd(),
  command: process.execPath,
  args: [controlFixture],
  env: { AGENTMUX_TEST_EXPLICIT_ENV: 'explicit' },
  cols: 80,
  rows: 24
})
const run = { runId }
const firstAttachment = await first.attachTerminal(runId, 0)
assert.equal(firstAttachment.gap, null)
appendReplay(firstEvents, firstAttachment)
await waitFor('fragmented UTF-8 output', () => output(firstEvents, run.runId).includes('control-ready'))
assert.equal(
  output(firstEvents, run.runId).includes('terminal-env:xterm-256color:truecolor:color-enabled'),
  true
)
assert.equal(
  output(firstEvents, run.runId).includes(`agentmux-env:1:true:amux ${installedCoreVersion}`),
  true
)
assert.equal(output(firstEvents, run.runId).includes('current-env:after-daemon:explicit'), true)
delete process.env.AGENTMUX_TEST_CURRENT_ENV
delete process.env.AGENTMUX_TEST_EXPLICIT_ENV
assert.equal(output(firstEvents, run.runId).includes('prefix:😀:tail'), true)
assert.equal(output(firstEvents, run.runId).includes('�'), false)
const beforeReconnect = (await first.listRuns()).find((candidate) => candidate.runId === run.runId)
assert.ok(beforeReconnect)
assert.ok(beforeReconnect.pid)
const originalPid = beforeReconnect.pid
await first.dispose()
first = null

const second = await connectLocalAgentMux()
const reconnected = (await second.listRuns()).find((candidate) => candidate.runId === run.runId)
assert.ok(reconnected)
assert.equal(reconnected.runId, run.runId)
assert.equal(reconnected.pid, originalPid)
const secondEvents = []
second.onEvent((event) => secondEvents.push(event))
const suffix = await second.attachTerminal(run.runId, Buffer.byteLength('prefix:'))
assert.equal(suffix.gap, null)
assert.equal(suffix.replay[0]?.startByte, Buffer.byteLength('prefix:'))
assert.equal(suffix.replay.map((event) => event.data).join('').includes('😀:tail'), true)

const recoverableInput = {
  ownerInstanceId,
  operationId: 'packed-abandoned-input-response',
  expectedByte: reconnected.acceptedInputBytes,
  data: 'dedup-once\n'
}
// Deliberately discard the first receipt, then recover it through a fresh public Client.
await second.writeTerminal(run, recoverableInput)
await waitFor('first recoverable input', () => output(secondEvents, run.runId).includes('input:dedup-once'))
await second.dispose()

const third = await connectLocalAgentMux()
const thirdEvents = []
third.onEvent((event) => thirdEvents.push(event))
const fullReplay = await third.attachTerminal(run.runId, 0)
const sharedReplay = await third.readRunReplay(run, Buffer.byteLength('prefix:'))
assert.equal(sharedReplay.replay[0]?.startByte, Buffer.byteLength('prefix:'))
assert.equal(sharedReplay.replay.map((event) => event.data).join('').includes('😀:tail'), true)
const recoveredInput = await third.writeTerminal(run, recoverableInput)
assert.deepEqual(recoveredInput.appliedByteRange, {
  startByte: recoverableInput.expectedByte,
  endByte: recoverableInput.expectedByte + Buffer.byteLength(recoverableInput.data)
})
const followingInput = {
  ownerInstanceId,
  operationId: 'packed-following-input',
  expectedByte: recoveredInput.acceptedThroughByte,
  data: 'after-dedup\n'
}
await third.writeTerminal(run, followingInput)
await waitFor('following recoverable input', () => output(thirdEvents, run.runId).includes('input:after-dedup'))
const completeOutput = fullReplay.replay.map((event) => event.data).join('') + output(thirdEvents, run.runId)
const dedupOccurrences = completeOutput.match(/input:dedup-once/gu)?.length ?? 0
assert.equal(dedupOccurrences, 1)

await third.resizeTerminal(run, 101, 37)
await waitFor('applied resize', () => output(thirdEvents, run.runId).includes('size:101x37'))
await third.signalTerminal(run, 'SIGINT')
await waitFor('interrupt receipt from the still-live process', () => (
  output(thirdEvents, run.runId).includes('interrupt-observed')
))
assert.equal((await third.listRuns()).find((candidate) => candidate.runId === run.runId)?.state, 'running')
await third.stopTerminal(run)

const stubbornEvents = []
const unsubscribe = third.onEvent((event) => stubbornEvents.push(event))
const stubborn = await third.createTerminal({
  workspacePath: process.cwd(),
  command: process.execPath,
  args: [stubbornFixture]
})
appendReplay(stubbornEvents, await third.attachTerminal(stubborn.runId, 0))
const stubbornOutput = await waitFor('stubborn process tree identities', () => {
  const text = output(stubbornEvents, stubborn.runId)
  return text.includes('stubborn-root:') && text.includes('stubborn-child:') ? text : null
})
const rootMatch = /stubborn-root:(\d+):(\d+)/u.exec(stubbornOutput)
const childMatch = /stubborn-child:(\d+)/u.exec(stubbornOutput)
assert.ok(rootMatch && childMatch)
const stubbornPids = [Number(rootMatch[1]), Number(rootMatch[2]), Number(childMatch[1])]
await third.stopTerminal({ runId: stubborn.runId })
await waitFor('complete stubborn process-tree stop', async () => (
  (await Promise.all(stubbornPids.map(processIsGone))).every(Boolean)
))
unsubscribe()

/**
 * 跑一次打包出来的 `amux` CLI。
 *
 * **没有挂钟预算。** 原先是 `timeout: 15_000`，20 处调用共用。实测健康情况下全部 20 次
 * 里最慢的是 `resume` 的 **191ms**；而负载 ~20 时它撞满 15 秒被 SIGTERM 杀掉——**79 倍**。
 * 这不是"界定一个慢操作"，是调度饥饿下杀死一个健康进程，与这个 fixture 里其余被删掉的预算同一个判断：
 * 两个预算守同一件事时，短的那个只贡献假阴性。上界由外层持有（跑这个脚本的那条 it 声明了 95 秒）。
 *
 * 这一族假阴性尤其难认，因为 `execFile` 超时的报错**从不说它超时了**：实测 message 只有
 * `Command failed: <argv>`，靠 `killed: true` / `signal: 'SIGTERM'` / `code: null` 才认得出。
 * 于是它长得就像"CLI 自己失败了"，而 stdout/stderr 都是空的。
 */
let controlEndpoint
const cliEnvironment = (env = {}) => {
  const inherited = { ...process.env }
  delete inherited.AGENTMUX_AGENT_SESSION_ID
  delete inherited.AGENTMUX_AGENT_CAPABILITY
  return { ...inherited, ...env }
}
const cli = async (args, env = {}) => await execFileAsync(agentmuxCli, [
  '--endpoint', 'unix:' + controlEndpoint, ...args
], { maxBuffer: 4 * 1024 * 1024, env: cliEnvironment(env) })
assert.ok(process.env.AGENTMUX_RUNTIME_DIRECTORY)
const capabilityRoot = await mkdtemp(join(process.env.AGENTMUX_RUNTIME_DIRECTORY, 'cap-'))
const capabilityReceiptPath = join(capabilityRoot, 'managed.json')
const nativeRecordEnv = {
  AGENTMUX_FAKE_INTERRUPT_AFTER_STOP: '1',
  AGENTMUX_FAKE_NATIVE_RECORD: '1',
  AGENTMUX_FAKE_NATIVE_RECORD_DIRECTORY: join(capabilityRoot, 'native'),
  AGENTMUX_FAKE_NATIVE_PRESERVE: '1'
}
let codexFirst = await connectLocalAgentMux()
function allowOnce(session, request, operationId) {
  return {
    agentSessionId: session.agentSessionId, expectedRun: session.run, operationId, expectedRequest: request,
    response: { kind: 'permission', requestId: request.id, decision: { outcome: 'selected', optionId: 'allow-once' } }
  }
}

// A notification proves a request exists, but has no connection to receive a decision.
const notice = await codexFirst.createAgent({
  agentSessionId: 'packed-permission-notice', createOperationId: 'packed-permission-notice-create',
  providerId: 'codex', executorId: 'codex', workspacePath: process.cwd(), commandOverride: fakeCodex,
  prompt: 'notice', env: { ...nativeRecordEnv, AGENTMUX_FAKE_PERMISSION_REQUEST: '1' }
})
const noticeRequest = await waitFor('permission notification', () =>
  codexFirst.agentSession(notice.agentSessionId).pendingInteraction?.request)
assert.equal(noticeRequest.kind, 'permission')
assert.equal(noticeRequest.permissionHook, undefined)
const noticeRun = (await codexFirst.statusAgent(notice.agentSessionId)).run
await assert.rejects(codexFirst.respondAgentInteraction(allowOnce(notice, noticeRequest, 'packed-notice-answer')),
  { code: 'AGENT_INTERACTION_UNCONFIRMED' })
assert.deepEqual(codexFirst.agentSession(notice.agentSessionId).pendingInteraction.request, noticeRequest)
const retainedNotice = (await codexFirst.statusAgent(notice.agentSessionId)).run
assert.equal(retainedNotice.runId, noticeRun.runId)
assert.equal(retainedNotice.state, 'running')
assert.equal(retainedNotice.acceptedInputBytes, noticeRun.acceptedInputBytes)
await codexFirst.stopAgent(notice.agentSessionId, notice.run)

const codexFirstEvents = []
const codexTimelinePublicationSnapshots = []
codexFirst.onEvent((event) => {
  codexFirstEvents.push(event)
  if (event.type === 'agent-timeline') {
    codexTimelinePublicationSnapshots.push(
      codexFirst.sessionTimeline(event.agentSessionId).then((snapshot) => ({ event, snapshot }))
    )
  }
})
const codex = await codexFirst.createAgent({
  agentSessionId: 'codex-semantic-1',
  createOperationId: `packed-codex-${crypto.randomUUID()}`,
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  prompt: 'first',
  commandOverride: fakeCodex,
  env: {
    AGENTMUX_FAKE_PROMPT_RENDER_MODE: 'historical-match',
    AGENTMUX_FAKE_CAPABILITY_RECEIPT: capabilityReceiptPath,
    ...nativeRecordEnv,
    AGENTMUX_FAKE_PERMISSION_REQUEST: 'callback'
  }
})
assert.equal('hookBindingId' in codex, false)
assert.equal('hookToken' in codex, false)
assert.equal('hookBindingId' in codexFirst.agentSessions()[0], false)
assert.equal('hookToken' in codexFirst.agentSessions()[0], false)
const codexSubject = (await codexFirst.runtimeProjection()).subjects.find((subject) => subject.kind === 'agent')
assert.ok(codexSubject)
assert.equal('hookBindingId' in codexSubject.agentSession, false)
assert.equal('hookToken' in codexSubject.agentSession, false)
assert.deepEqual(codex.terminalHandshake, {
  run: { runId: codex.run.runId },
  operationId: codex.terminalHandshake?.operationId,
  inputByteRange: { startByte: 0, endByte: 5 },
  acknowledged: true
})
assert.ok(codex.terminalHandshake.operationId)
const codexAttachment = await codexFirst.reattachAgent(codex.agentSessionId, 0)
const codexSharedReplay = await codexFirst.readRunReplay(codex.run, 0)
assert.equal(codexSharedReplay.run.kind, 'agent')
assert.equal(codexSharedReplay.run.agentSessionId, codex.agentSessionId)
await waitFor('Codex native Hook identity', () => (
  codexFirst.agentSession(codex.agentSessionId).nativeHandle?.kind === 'provider' &&
  codexFirstEvents.some((event) => (
    event.type === 'agent-status' && event.agentSessionId === codex.agentSessionId && event.state === 'waiting'
  ))
))
const originalNative = { kind: 'provider', providerId: 'codex', sessionId: 'native-' + codex.agentSessionId,
  transcriptPath: realpathSync(join(nativeRecordEnv.AGENTMUX_FAKE_NATIVE_RECORD_DIRECTORY, `rollout-${codex.agentSessionId}.jsonl`)) }
function verifyNativeSource(client, run, prior) {
  const current = client.agentSession(codex.agentSessionId)
  assert.deepEqual(current.nativeHandle, originalNative)
  assert.equal(current.run.runId, run.runId)
  assert.equal(current.hookReceipt?.run.runId, run.runId)
  assert.equal(current.hookReceipt.subject?.kind, 'main')
  assert.equal(current.hookReceipt.subject.nativeSessionId, originalNative.sessionId)
  if (prior) {
    const bytes = readFileSync(originalNative.transcriptPath)
    assert.ok(prior.length > 0 && bytes.length > prior.length && bytes.subarray(0, prior.length).equals(prior),
      'The resumed CLI appends to the same native record without replacing original bytes')
  }
}
verifyNativeSource(codexFirst, codex.run)
const initialInteraction = codexFirst.agentSession(codex.agentSessionId).pendingInteraction?.request
assert.equal(initialInteraction?.kind, 'permission')
assert.equal(codexFirstEvents.some((event) => (
  event.type === 'interaction' && event.request.id === initialInteraction.id
)), true)
const packedPromptCondition0 = agentPromptCondition(codexFirst.agentSession(codex.agentSessionId))
await assert.rejects(
  codexFirst.submitAgentPrompt({
    ...packedPromptCondition0,
    agentSessionId: codex.agentSessionId,
    operationId: 'packed-prompt-while-interaction-pending',
    prompt: 'must-not-bypass-permission'
  }),
  (error) => error?.code === 'AGENT_INTERACTION_PENDING'
)
// Automatic terminal protocol replies preserve the typed request and remain writable.
await codexFirst.writeAgent({ agentSessionId: codex.agentSessionId, expectedRun: codex.run, data: '\u001b[0n', source: 'terminal-protocol' })
assert.equal(codexFirst.agentSession(codex.agentSessionId).pendingInteraction.request.id, initialInteraction.id)
assert.equal(initialInteraction.permissionHook.receiptId, initialInteraction.id)
const permissionCursor = (await codexFirst.statusAgent(codex.agentSessionId)).run.acceptedInputBytes
const answer = allowOnce(codex, initialInteraction, 'packed-response')
const decision = await codexFirst.respondAgentInteraction(answer)
assert.equal(decision.delivery, 'hook-written')
assert.equal((await codexFirst.statusAgent(codex.agentSessionId)).run.acceptedInputBytes, permissionCursor)
await waitFor('Codex permission response settlement', () => (
  !agentInteractionActiveRequest(codexFirst.agentSession(codex.agentSessionId).pendingInteraction) &&
  output(codexFirstEvents, codex.run.runId).includes('codex-permission-allowed')
))
const returned = await waitFor('original permission turn ended in the native record', () => {
  const hook = codexFirst.agentSession(codex.agentSessionId).pendingInteraction.request.permissionHook
  return hook.nativeTurnEnded && hook
})
assert.ok(returned.nativeTurnEnded.recordId)
assert.equal(returned.receiptId, initialInteraction.id)
assert.equal(returned.closed, 'decision-returned')
assert.equal(returned.response.delivery, 'connection-written')
assert.equal(returned.response.operationId, answer.operationId)
assert.deepEqual(returned.response.value, answer.response)
assert.equal(decision.inputByteRange, undefined)
assert.equal(decision.nativeAdoption, 'unknown')
const initialReadiness = await waitFor('Codex ready prompt epoch', () => {
  const readiness = codexFirst.agentSession(codex.agentSessionId).terminalPromptReadiness
  return readiness?.readyThroughByte === undefined ? null : readiness
})
assert.equal(initialReadiness.source, 'native-stop')
assert.equal(initialReadiness.readyThroughByte, initialReadiness.outputCursorBytes)
const initialTimeline = await codexFirst.sessionTimeline(codex.agentSessionId)
const initialTimelineEvents = codexFirstEvents.filter((event) => (
  event.type === 'agent-timeline' && event.agentSessionId === codex.agentSessionId
))
assert.ok(initialTimeline.revision > 0)
assert.equal(initialTimeline.agentSessionId, codex.agentSessionId)
assert.equal(initialTimelineEvents.length, initialTimeline.revision)
assert.deepEqual(
  initialTimelineEvents.map((event) => event.revision).sort((left, right) => left - right),
  Array.from({ length: initialTimeline.revision }, (_value, index) => index + 1)
)
assert.equal(initialTimeline.items.some((item) => (
  item.kind === 'user_message' && item.source === 'user' && item.content === 'first'
)), true)
assert.equal(initialTimeline.items.some((item) => (
  item.id === `${codex.run.runId}:${initialInteraction.id}:0` && item.source === 'native-hook' &&
  item.kind === 'tool_call' && item.eventName === 'PermissionRequest' && item.toolName === 'Bash'
)), true)
for (const publication of await Promise.all(codexTimelinePublicationSnapshots)) {
  assert.equal(publication.snapshot.agentSessionId, publication.event.agentSessionId)
  assert.ok(publication.snapshot.revision >= publication.event.revision)
}
const outputThroughByte = (await codexFirst.statusAgent(codex.agentSessionId)).run.latestOutputBytes
assert.ok(outputThroughByte > 0)
const freshViewReplay = await codexFirst.readRunReplay(codex.run, 0)
assert.ok(freshViewReplay.replay.length > 0)
assert.ok(freshViewReplay.replay[0].startByte < outputThroughByte)
assert.ok(freshViewReplay.replay.at(-1).endByte >= outputThroughByte)
assert.equal(Object.hasOwn(codexFirst.agentSession(codex.agentSessionId), 'outputCursorBytes'), false)
assert.equal(codexFirst.resolveAgentSession({ kind: 'run', run: codex.run }).agentSessionId, codex.agentSessionId)
assert.equal(codexFirst.resolveAgentSession({
  kind: 'provider-native',
  providerId: 'codex',
  sessionId: 'native-codex-semantic-1'
}).agentSessionId, codex.agentSessionId)
assert.equal(codexFirstEvents.some((event) => (
  event.type === 'agent-status' && event.agentSessionId === codex.agentSessionId && event.state === 'waiting'
)), true)
assert.equal((await codexFirst.statusAgent(codex.agentSessionId)).run.state, 'running')
const codexPid = (await codexFirst.statusAgent(codex.agentSessionId)).run.pid
assert.ok(codexPid)
await codexFirst.dispose()
codexFirst = null

let packedControlClient = await connectLocalAgentMux()
const packedHost = await startPackedPublicControl({ codex, fakeCodex, nativeRecordEnv,
  coreClients: () => packedControlClient ? [{ hostId: 'local', client: packedControlClient }] : [],
  connectCore: async () => packedControlClient,
  // Both RPC and Desktop control borrow this client; the phase owns its disposal.
  disposeCore: async () => {} })
const { controlServer, agentRegion } = packedHost
controlEndpoint = controlServer.path
const managedEnv = { AGENTMUX_ENV: '1', AGENTMUX_AGENT_SESSION_ID: codex.agentSessionId,
  AGENTMUX_AGENT_CAPABILITY: JSON.parse(readFileSync(capabilityReceiptPath, 'utf8')).capability }
await exercisePackedPublicControl(cli, managedEnv, packedHost)
const cliStatus = JSON.parse((await cli(['agent', 'inspect', '--session', codex.agentSessionId])).stdout)
assert.equal(cliStatus.ok, true)
assert.equal(cliStatus.operation, 'agent.inspect')
assert.equal(cliStatus.result.session.agentSessionId, codex.agentSessionId)
assert.equal(cliStatus.result.session.run.runId, codex.run.runId)
const cliList = JSON.parse((await cli(['agent', 'ls'])).stdout)
assert.equal(cliList.operation, 'agent.ls')
assert.equal(cliList.result.sessions.length, 1)
assert.equal(cliList.result.sessions[0].session.agentSessionId, codex.agentSessionId)
for (const args of [
  ['--session', codex.agentSessionId],
  ['--provider-native', 'native-codex-semantic-1', '--provider', 'codex'],
  ['--run', codex.run.runId]
]) {
  const resolved = JSON.parse((await cli(['agent', 'inspect', ...args])).stdout)
  assert.equal(resolved.operation, 'agent.inspect')
  assert.equal(resolved.result.session.agentSessionId, codex.agentSessionId)
}
const utf8Request = { jsonrpc: '2.0', id: 'packed-继续', method: 'space.inspect',
  params: { target: { tabId: agentRegion.tabId } } }
const utf8Bytes = Buffer.from(`${JSON.stringify(utf8Request)}\n`, 'utf8')
const utf8Start = utf8Bytes.indexOf(Buffer.from('继续', 'utf8'))
assert.ok(utf8Start >= 0)
const utf8Receipt = await rawControlReceipt(controlServer.path, utf8Request, utf8Start + 1)
assert.equal(utf8Receipt.id, utf8Request.id)
assert.equal(utf8Receipt.result.presentation.tab.tabId, agentRegion.tabId)
const cliAttachment = (await cli([
  'agent', 'output', '--session', codex.agentSessionId, '--after-byte', '0'
])).stdout.trim().split('\n').map(line => JSON.parse(line))
assert.equal(cliAttachment[0].result.initial.session.agentSessionId, codex.agentSessionId)
assert.equal(cliAttachment[0].result.method, 'agent.output')
assert.equal(cliAttachment.at(-1).params.event.type, 'end')
const followReader = spawnOwned(agentmuxCli, [
  '--endpoint', 'unix:' + controlEndpoint,
  'agent', 'output', '--session', codex.agentSessionId, '--after-byte', '0', '--follow'
], { env: cliEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] })
const followAttached = await firstJsonLine(followReader, 'session output follower')
assert.equal(followAttached.jsonrpc, '2.0')
assert.equal(followAttached.result.method, 'agent.output')
assert.equal(followAttached.result.initial.session.agentSessionId, codex.agentSessionId)
followReader.kill('SIGINT')
await once(followReader, 'exit')
assert.equal(
  JSON.parse((await cli(['agent', 'inspect', '--session', codex.agentSessionId])).stdout)
    .result.session.run.runId,
  codex.run.runId
)
// Keep one semantic Client alive across the turn-end event. Short-lived Control Clients
// correctly dispose their observers; a later raw reattachment cannot recreate that observation.
const codexSecond = await connectLocalAgentMux()
const codexSecondEvents = []
codexSecond.onEvent((event) => codexSecondEvents.push(event))
// The test CLI owns a terminal, but no native message queue. An explicit
// current-terminal send must carry the original human envelope byte for byte.
async function sendTerminalMessage(client, session, body) {
  const { result } = JSON.parse((await cli(['agent', 'send', '--execution', 'immediate',
    '--to-session', session.agentSessionId, '--expect-run', session.run.runId, '--text', body])).stdout)
  assert.equal(result.envelope.body, body)
  const key = result.inputReceipt.key
  assert.equal(key.messageId, result.messageId)
  assert.equal(key.agentSessionId, session.agentSessionId)
  assert.deepEqual(key.expectedRun, session.run)
  const confirmed = await waitFor('original CLI terminal input', async () => {
    const receipt = await client.inspectAgentInput({ key })
    assert.equal(receipt?.control.waiting?.failure, undefined)
    return receipt?.status === 'terminal-confirmed' && receipt
  })
  const message = renderHumanMessage(result.messageId, body)
  assert.equal(confirmed.admission.admission.intent.prompt, message)
  return message
}
const followupMessage = await sendTerminalMessage(packedControlClient, codex, 'continue\nwith details')
await cli(['agent', 'interrupt', '--session', codex.agentSessionId])

const codexReconnected = await codexSecond.statusAgent(codex.agentSessionId)
assert.equal(codexReconnected.run.runId, codex.run.runId)
assert.equal(codexReconnected.run.pid, codexPid)
assert.equal(codexSecond.agentSessions().length, 1)
const codexReplay = await codexSecond.reattachAgent(codex.agentSessionId, 0)
const replayText = codexAttachment.attachment.replay.map((event) => event.data).join('') +
  codexReplay.attachment.replay.map((event) => event.data).join('')
const liveText = () => codexSecondEvents.flatMap((event) => (
  event.type === 'terminal-output' ? [event.data] : []
)).join('')
const normalizeOutput = (text) => text.replaceAll('\r\n', '\n')
const currentCodexOutput = async () => {
  const snapshot = await codexSecond.readRunReplay(codex.run, 0)
  return normalizeOutput(snapshot.replay.map((event) => event.data).join('') + liveText())
}
await waitFor('Codex Provider submit sequence', async () => (
  (await currentCodexOutput()).includes(`codex-submit:${followupMessage}:accepted`)
))
const codexReplayText = normalizeOutput(`${replayText}${await currentCodexOutput()}`)
function assertLaunchBody(text, expected) {
  const argv = text.slice(text.indexOf('codex-ready:') + 'codex-ready:'.length).split('\n\u001b')[0]
  const human = parseAgentMuxMessagePrefix(argv.split('\n\n').at(-1))
  assert.ok(human?.declaredHumanMessageId)
  assert.equal(human.body, expected)
}
assertLaunchBody(codexReplayText, 'first')
assert.equal(codexReplayText.includes(`codex-submit:${followupMessage}:accepted`), true)
assert.equal(
  codexReplayText.includes(`codex-composer-rendered:${Buffer.byteLength(followupMessage)}`),
  true
)
assert.equal(codexReplayText.includes('codex-composer-near-miss'), true)
assert.equal(codexReplayText.includes('codex-historical-prompt-match'), true)
assert.equal(codexReplayText.includes('codex-ignored-early-enter'), false)
assert.equal(codexReplayText.includes('codex-interrupt'), true)
assert.equal(codexReplayText.includes('\u001b[?7u'), false)
assert.equal(codexReplayText.includes('\u001b[13u'), false)
const timelineAfterSubmittedPrompt = await codexSecond.sessionTimeline(codex.agentSessionId)
assert.ok(timelineAfterSubmittedPrompt.revision > initialTimeline.revision)
assert.equal(timelineAfterSubmittedPrompt.items.some((item) => (
  item.kind === 'user_message' && item.source === 'user' && item.content === followupMessage
)), true)
const handshakeQueryIndex = codexReplayText.indexOf('\u001b[?u')
const handshakeAckIndex = codexReplayText.indexOf('codex-handshake:kitty-flags-0')
const initialPromptIndex = codexReplayText.indexOf('codex-ready:')
const submittedPromptIndex = codexReplayText.indexOf(`codex-submit:${followupMessage}:accepted`)
assert.ok(handshakeQueryIndex >= 0)
assert.ok(handshakeAckIndex > handshakeQueryIndex)
assert.ok(initialPromptIndex > handshakeAckIndex)
assert.ok(submittedPromptIndex > handshakeAckIndex)
let nextReadinessDiagnosticAt = Date.now()
try {
  await waitFor('next ready prompt epoch', async () => {
    // Control requests used a different, short-lived Client. Read that owner's durable
    // facts; agentSession/statusAgent alone only inspect this Client's registry cache.
    const cached = codexSecond.agentSession(codex.agentSessionId)
    const fresh = await codexSecond.refreshAgentSession(codex.agentSessionId, codex.run)
    const readiness = fresh.terminalPromptReadiness
    if (readiness?.id !== initialReadiness.id && readiness?.readyThroughByte !== undefined) return true
    if (Date.now() - nextReadinessDiagnosticAt >= 10_000) {
      nextReadinessDiagnosticAt = Date.now()
      const replay = await codexSecond.readRunReplay(codex.run, 0)
      process.stderr.write(`[packed-consumer] next ready prompt epoch facts ${JSON.stringify({
        initialReadinessId: initialReadiness.id,
        cachedReadiness: cached.terminalPromptReadiness,
        durableReadiness: readiness,
        terminalPromptSubmission: fresh.terminalPromptSubmission,
        hookReceipt: fresh.hookReceipt,
        agentErrors: codexSecondEvents.filter((event) => event.type === 'agent-error'),
        outputTail: replay.replay.map((event) => event.data).join('').slice(-1_500)
      })}\n`)
    }
    return false
  })
} catch (error) {
  const session = codexSecond.agentSession(codex.agentSessionId)
  const agentErrors = codexSecondEvents.filter((event) => event.type === 'agent-error')
  const debugAttachment = (await cli([
    'agent', 'output', '--session', codex.agentSessionId, '--after-byte', '0'
  ])).stdout.trim().split('\n').map(line => JSON.parse(line))
  throw new Error(`${error.message}\n${JSON.stringify({
    terminalPromptReadiness: session.terminalPromptReadiness,
    terminalPromptSubmission: session.terminalPromptSubmission,
    agentErrors,
    outputTail: Buffer.concat(debugAttachment.slice(1).filter(frame => frame.params.event.type === 'output')
      .map(frame => Buffer.from(frame.params.event.data.dataBase64, 'base64'))).toString('utf8').slice(-1_500)
  }, null, 2)}`)
}
const oversizedPrompt = 'x'.repeat(64 * 1024 + 1)
const packedPromptCondition1 = agentPromptCondition(codexSecond.agentSession(codex.agentSessionId))
await assert.rejects(
  codexSecond.submitAgentPrompt({
    ...packedPromptCondition1,
    agentSessionId: codex.agentSessionId,
    operationId: 'packed-codex-empty-prompt',
    prompt: ''
  }),
  (error) => error?.code === 'INVALID_AGENT_PROMPT'
)
// The optional launch-context budget no longer truncates or rejects terminal input.
const priorLongEpoch = codexSecond.agentSession(codex.agentSessionId).terminalPromptReadiness.id
const beforeLong = await codexSecond.statusAgent(codex.agentSessionId)
const longPlan = codexSecond.providers.get('codex').planPromptInput(oversizedPrompt)
await codexSecond.submitAgentPrompt({
  ...packedPromptCondition1, agentSessionId: codex.agentSessionId, execution: 'immediate',
  operationId: 'packed-codex-oversized-prompt', prompt: oversizedPrompt
})
assert.equal((await codexSecond.statusAgent(codex.agentSessionId)).run.acceptedInputBytes,
  beforeLong.run.acceptedInputBytes + Buffer.byteLength(longPlan.payload + longPlan.submit))
await waitFor('ready prompt epoch after long input', async () => {
  const readiness = (await codexSecond.refreshAgentSession(codex.agentSessionId, codex.run)).terminalPromptReadiness
  return readiness?.readyThroughByte === undefined || readiness.id === priorLongEpoch ? null : readiness
})
const longSubmissions = readFileSync(originalNative.transcriptPath, 'utf8').trimEnd().split('\n')
  .map(line => JSON.parse(line))
  .filter(({ type, payload }) => type === 'response_item' && payload.role === 'user' &&
    payload.content.some(part => part.type === 'input_text' && part.text === oversizedPrompt))
assert.equal(longSubmissions.length, 1)
const packedPromptCondition2 = agentPromptCondition(codexSecond.agentSession(codex.agentSessionId))
await codexSecond.submitAgentPrompt({
    ...packedPromptCondition2,
  agentSessionId: codex.agentSessionId,
  operationId: 'packed-codex-exit', execution: 'immediate',
  prompt: 'exit'
})
await waitFor('Codex Run exit', async () => (
  (await codexSecond.statusAgent(codex.agentSessionId)).run.state === 'exited'
))
const packedPromptCondition3 = agentPromptCondition(codexSecond.agentSession(codex.agentSessionId))
await assert.rejects(
  codexSecond.submitAgentPrompt({
    ...packedPromptCondition3,
    agentSessionId: codex.agentSessionId,
    operationId: 'packed-codex-after-exit',
    prompt: 'must-not-reach-exited-run'
  }),
  (error) => error?.code === 'STALE_AGENT_SESSION'
)
// Isolate ownership from the race below. The original RPC owner still holds
// the live ingress, so another client cannot bind a replacement.
const occupiedIngress = await codexSecond.ensureAgentContinuity({
  agentSessionId: codex.agentSessionId, expectedRun: codex.run,
  operationId: 'packed-held-ingress', env: nativeRecordEnv, commandOverride: fakeCodex
})
assert.equal(occupiedIngress.kind, 'conflict')
assert.equal(occupiedIngress.reason, 'lifecycle-busy')
assert.equal(occupiedIngress.evidence.kind, 'hook-ingress-owner')
await codexSecond.dispose()
// The public RPC server borrows the current phase's semantic owner. Release its previous
// client before the two continuity clients compete for the single Hook ingress.
await packedControlClient.dispose()
packedControlClient = null

const contenders = [await connectLocalAgentMux(), await connectLocalAgentMux()]
const continuityTimelineBefore = await contenders[0].sessionTimeline(codex.agentSessionId)
const beforeContinuity = readFileSync(originalNative.transcriptPath)
const continuityResults = await Promise.all(contenders.map((client, index) =>
  client.ensureAgentContinuity({
    agentSessionId: codex.agentSessionId, expectedRun: codex.run,
    operationId: 'packed-continuity-' + index, env: nativeRecordEnv, commandOverride: fakeCodex
  })))
assert.deepEqual(
  continuityResults.map((result) => result.kind).sort(),
  ['conflict', 'resumed'],
  JSON.stringify(continuityResults.map(({ kind, evidence }) => ({ kind, evidence })))
)
const continuityConflict = continuityResults.find((result) => result.kind === 'conflict')
assert.equal(continuityConflict.agentSessionId, codex.agentSessionId)
assert.deepEqual(continuityConflict.previousRun, codex.run)
assert.equal(continuityConflict.reason, 'lifecycle-busy')
assert.equal(continuityConflict.evidence.kind, 'agent-session-store')
const continuityResumed = continuityResults.find((result) => result.kind === 'resumed')
assert.ok(continuityResumed)
const continuityClient = contenders[continuityResults.indexOf(continuityResumed)]
const continuityContender = contenders[continuityResults.indexOf(continuityConflict)]
packedControlClient = continuityClient
const refreshed = await continuityContender.refreshAgentSession(codex.agentSessionId)
assert.deepEqual(refreshed.run, continuityResumed.run)
assert.deepEqual(refreshed.nativeHandle, originalNative)
assert.equal(continuityResumed.session.agentSessionId, codex.agentSessionId)
assert.notEqual(continuityResumed.run.runId, codex.run.runId)
const continuityRuns = (await continuityClient.listRuns()).filter((run) => (
  run.kind === 'agent' && run.agentSessionId === codex.agentSessionId
))
assert.deepEqual(continuityRuns.map((run) => run.runId), [continuityResumed.run.runId])
const disconnectedContinuity = await connectLocalAgentMux()
disconnectedContinuity.disconnect()
await assert.rejects(
  disconnectedContinuity.ensureAgentContinuity({
    agentSessionId: codex.agentSessionId,
    expectedRun: continuityResumed.run,
    operationId: 'packed-continuity-transport-error',
    env: nativeRecordEnv,
    commandOverride: fakeCodex
  }),
  (error) => error?.code === 'CTXMUX_DISCONNECTED'
)
assert.deepEqual(
  (await continuityClient.listRuns()).filter((run) => (
    run.kind === 'agent' && run.agentSessionId === codex.agentSessionId
  )).map((run) => run.runId),
  [continuityResumed.run.runId]
)
await disconnectedContinuity.dispose()
// 监听要装在 reattach **之前**：两者之间抵达的实时事件没有别处可收。
const continuityEvents = []
continuityClient.onEvent((event) => continuityEvents.push(event))
await reattachAgentWithReplay(continuityClient, codex.agentSessionId, continuityEvents)
await waitFor('promptless native continuity', () => (
  output(continuityEvents, continuityResumed.run.runId).includes('codex-ready:')
))
await waitFor('promptless continuity readiness', () => (
  continuityClient.agentSession(codex.agentSessionId).terminalPromptReadiness?.source === 'native-stop' &&
  continuityClient.agentSession(codex.agentSessionId).terminalPromptReadiness?.readyThroughByte !== undefined
))
verifyNativeSource(continuityClient, continuityResumed.run, beforeContinuity)
const continuityTimelineAfter = await continuityClient.sessionTimeline(codex.agentSessionId)
assert.deepEqual(
  continuityTimelineAfter.items.filter((item) => item.kind === 'user_message').map((item) => item.content),
  continuityTimelineBefore.items.filter((item) => item.kind === 'user_message').map((item) => item.content)
)
const packedPromptCondition4 = agentPromptCondition(continuityClient.agentSession(codex.agentSessionId))
await continuityClient.submitAgentPrompt({
    ...packedPromptCondition4, execution: 'immediate',
  agentSessionId: codex.agentSessionId,
  operationId: 'packed-continuity-exit',
  prompt: 'exit'
})
await waitFor('promptless continuity Run exit', async () => (
  (await continuityClient.statusAgent(codex.agentSessionId)).run.state === 'exited'
))
const beforeRollback = readFileSync(originalNative.transcriptPath)
await continuityClient.dispose()
await continuityContender.dispose()
packedControlClient = null

// Losing an acknowledgement cannot authorize killing a healthy resumed Run.
const lostCommit = new Error('packed resume commit acknowledgement lost')
let committedRun
class LoseResumeAck extends AgentMuxFileAgentSessionStore {
  async commitLifecycle(reservation, next, ...args) {
    const result = await super.commitLifecycle(reservation, next, ...args)
    if (reservation.kind === 'resume') {
      committedRun = next.run
      throw lostCommit
    }
    return result
  }
}
const commitClient = await connectLocalAgentMux({ store: new LoseResumeAck() })
const committed = await commitClient.ensureAgentContinuity({
  agentSessionId: codex.agentSessionId, expectedRun: continuityResumed.run,
  operationId: 'packed-continuity-resume-commit-failure', env: nativeRecordEnv, commandOverride: fakeCodex
})
assert.equal(committed.kind, 'resumed')
assert.deepEqual(committed.run, committedRun)
assert.notDeepEqual(committed.run, continuityResumed.run)
assert.equal((await commitClient.statusAgent(codex.agentSessionId)).run.state, 'running')
await waitFor('confirmed native source after lost resume acknowledgement', () =>
  commitClient.agentSession(codex.agentSessionId).terminalPromptReadiness?.readyThroughByte !== undefined)
verifyNativeSource(commitClient, committed.run, beforeRollback)
await commitClient.submitAgentPrompt({
  ...agentPromptCondition(commitClient.agentSession(codex.agentSessionId)),
  agentSessionId: codex.agentSessionId, operationId: 'packed-commit-recovered-exit', execution: 'immediate', prompt: 'exit'
})
await waitFor('commit recovery Run exit', async () => (await commitClient.statusAgent(codex.agentSessionId)).run.state === 'exited')
await commitClient.dispose()

// A real bootstrap exit before handshake, plus a lost cleanup receipt, must
// preserve the previous binding, the retired failed Run and both errors.
const cleanupFailure = new Error('packed resume rollback receipt failed')
let failedRun
class LoseRollbackAck extends AgentMuxFileAgentSessionStore {
  async commitLifecycle(reservation, next, ...args) {
    if (reservation.kind === 'resume') failedRun = next.run
    return super.commitLifecycle(reservation, next, ...args)
  }
  async releaseLifecycle(reservation, ...args) {
    await super.releaseLifecycle(reservation, ...args)
    if (reservation.kind === 'resume') throw cleanupFailure
  }
}
const resumeRollbackClient = await connectLocalAgentMux({ store: new LoseRollbackAck() })
packedControlClient = resumeRollbackClient
let resumeRollbackError
try {
  await resumeRollbackClient.ensureAgentContinuity({
    agentSessionId: codex.agentSessionId, expectedRun: committed.run,
    operationId: 'packed-continuity-bootstrap-failure',
    env: { ...nativeRecordEnv, AGENTMUX_FAKE_NATIVE_RESUME_FAILURE: 'always',
      AGENTMUX_FAKE_NATIVE_RESUME_FAILURE_DIRECTORY: capabilityRoot },
    commandOverride: fakeCodex
  })
} catch (error) {
  resumeRollbackError = error
}
assert.equal(resumeRollbackError.code, 'AGENT_TERMINAL_HANDSHAKE_FAILED')
assert.ok(resumeRollbackError.cause instanceof AggregateError)
assert.equal(resumeRollbackError.cause.errors[0].code, 'AGENT_TERMINAL_HANDSHAKE_FAILED')
assert.equal(resumeRollbackError.cause.errors[1], cleanupFailure)
const restored = await resumeRollbackClient.refreshAgentSession(codex.agentSessionId)
assert.deepEqual(restored.run, committed.run)
assert.deepEqual(restored.nativeHandle, originalNative)
assert.ok(restored.retiredRuns.some(run => run.runId === failedRun.runId))
assert.equal((await resumeRollbackClient.listRuns()).some(run => run.runId === failedRun.runId), false)
await resumeRollbackClient.dispose()
packedControlClient = null

packedControlClient = await connectLocalAgentMux()
const resumePrompt = 'packed native resume prompt'
const resumeResult = JSON.parse((await cli([
  'agent', 'resume', '--session', codex.agentSessionId, '--text', resumePrompt
])).stdout)
const codexThird = packedControlClient
const resumed = codexThird.agentSession(codex.agentSessionId)
assert.equal(resumeResult.result.runId, resumed.run.runId)
assert.equal(resumed.agentSessionId, codex.agentSessionId)
assert.notEqual(resumed.run.runId, codex.run.runId)
assert.notEqual(resumed.run.runId, continuityResumed.run.runId)
assert.deepEqual(resumed.terminalHandshake?.inputByteRange, { startByte: 0, endByte: 5 })
assert.equal(resumed.terminalHandshake?.acknowledged, true)
assert.equal(codexThird.agentSessions().length, 1)
const codexThirdEvents = []
codexThird.onEvent((event) => codexThirdEvents.push(event))
await reattachAgentWithReplay(codexThird, resumed.agentSessionId, codexThirdEvents)
await waitFor('native resume argv prompt', () => (
  output(codexThirdEvents, resumed.run.runId).includes('codex-composer-ready-frame')
))
assert.ok(normalizeOutput(output(codexThirdEvents, resumed.run.runId))
  .includes(`codex-ready:${composeAgentResumePrompt(resumePrompt).text}\n`))
await waitFor('resumed Codex Hook receipt', () => (
  codexThird.agentSession(resumed.agentSessionId).hookReceipt?.run.runId === resumed.run.runId
))
verifyNativeSource(codexThird, resumed.run, beforeRollback)
const resumedTimeline = await codexThird.sessionTimeline(resumed.agentSessionId)
assert.equal(resumedTimeline.agentSessionId, codex.agentSessionId)
assert.ok(resumedTimeline.revision > timelineAfterSubmittedPrompt.revision)
assert.equal(resumedTimeline.items.some((item) => (
  item.kind === 'user_message' && item.source === 'user' && item.content === resumePrompt
)), true)
assert.equal(resumedTimeline.items.some((item) => item.content === followupMessage), true)
assert.equal(resumedTimeline.items.some((item) => item.id.startsWith(`${resumed.run.runId}:`)), true)
await waitFor('resumed Codex ready prompt epoch', () => (
  codexThird.agentSession(resumed.agentSessionId).terminalPromptReadiness?.readyThroughByte !== undefined
))
assert.throws(
  () => codexThird.resolveAgentSession({ kind: 'run', run: codex.run }),
  (error) => error?.code === 'STALE_AGENT_SESSION_BINDING'
)
const reboundBeforeStaleResize = (await codexThird.statusAgent(resumed.agentSessionId)).run
assert.equal(reboundBeforeStaleResize.runId, resumed.run.runId)
await assert.rejects(
  codexThird.resizeAgent(resumed.agentSessionId, codex.run, 111, 43),
  (error) => error?.code === 'STALE_AGENT_SESSION'
)
const reboundAfterStaleResize = (await codexThird.statusAgent(resumed.agentSessionId)).run
assert.deepEqual(
  {
    runId: reboundAfterStaleResize.runId,
    cols: reboundAfterStaleResize.cols,
    rows: reboundAfterStaleResize.rows
  },
  {
    runId: reboundBeforeStaleResize.runId,
    cols: reboundBeforeStaleResize.cols,
    rows: reboundBeforeStaleResize.rows
  }
)
assert.deepEqual(
  await codexThird.resizeAgent(resumed.agentSessionId, resumed.run, 109, 41),
  { runId: resumed.run.runId, cols: 109, rows: 41 }
)
await assert.rejects(
  codexThird.stopAgent(resumed.agentSessionId, codex.run),
  (error) => error?.code === 'STALE_AGENT_SESSION'
)
const reboundAfterStaleStop = (await codexThird.statusAgent(resumed.agentSessionId)).run
assert.deepEqual(
  {
    runId: reboundAfterStaleStop.runId,
    state: reboundAfterStaleStop.state
  },
  { runId: resumed.run.runId, state: 'running' }
)
await assert.rejects(
  cli(['agent', 'inspect', '--run', codex.run.runId]),
  error => {
    const failure = JSON.parse(error.stderr)
    assert.equal(failure.ok, false)
    assert.equal(failure.operation, 'agent.inspect')
    assert.equal(failure.error.code, 'UNKNOWN_AGENT_SESSION')
    return true
  }
)
const packedPromptCondition5 = agentPromptCondition(codexThird.agentSession(resumed.agentSessionId))
await codexThird.submitAgentPrompt({
    ...packedPromptCondition5, execution: 'immediate',
  agentSessionId: resumed.agentSessionId,
  operationId: 'packed-codex-resumed-exit',
  prompt: 'exit'
})
await waitFor('resumed Codex Run natural exit', async () => (
  (await codexThird.statusAgent(resumed.agentSessionId)).run.state === 'exited'
))
await codexThird.dispose()
packedControlClient = await connectLocalAgentMux()
await cli(['agent', 'stop', '--session', resumed.agentSessionId])
await packedControlClient.dispose()
packedControlClient = null
const codexStopped = await connectLocalAgentMux()
assert.deepEqual(codexStopped.agentSessions(), [])
const retiredContinuity = await codexStopped.ensureAgentContinuity({
  agentSessionId: resumed.agentSessionId,
  expectedRun: resumed.run,
  operationId: 'packed-continuity-retired'
})
const { continuity: retirement, ...retiredOutcome } = retiredContinuity
assert.equal(retirement.operationId, 'packed-continuity-retired')
assert.equal(retirement.kind, 'retired')
assert.equal(retirement.agentSessionId, resumed.agentSessionId)
assert.deepEqual(retirement.previousRun, resumed.run)
assert.deepEqual(retirement.evidence, retiredOutcome.evidence)
assert.deepEqual({
  ...retiredOutcome,
  evidence: { kind: retiredContinuity.evidence.kind }
}, {
  kind: 'retired',
  agentSessionId: resumed.agentSessionId,
  previousRun: resumed.run,
  evidence: { kind: 'user-retired' }
})
assert.equal(typeof retiredContinuity.evidence.observedAt, 'number')
await codexStopped.dispose()

const literalPromptClient = await connectLocalAgentMux()
packedControlClient = literalPromptClient
const literalPromptEvents = []
literalPromptClient.onEvent((event) => literalPromptEvents.push(event))
const literalPromptAgent = await literalPromptClient.createAgent({
  agentSessionId: 'codex-literal-option-prompt',
  createOperationId: 'packed-codex-literal-option-create',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  commandOverride: fakeCodex,
  env: nativeRecordEnv
})
await reattachAgentWithReplay(literalPromptClient, literalPromptAgent.agentSessionId, literalPromptEvents)
await waitFor('literal prompt Agent ready epoch', () => (
  literalPromptClient.agentSession(literalPromptAgent.agentSessionId)
    .terminalPromptReadiness?.source === 'native-stop' &&
  literalPromptClient.agentSession(literalPromptAgent.agentSessionId)
    .terminalPromptReadiness?.readyThroughByte !== undefined
))
const literalMessage = await sendTerminalMessage(literalPromptClient, literalPromptAgent, '--help')
await waitFor('literal option-like prompt submitted', () => (
  normalizeOutput(output(literalPromptEvents, literalPromptAgent.run.runId)).includes(`codex-submit:${literalMessage}:accepted`)
))
await literalPromptClient.dispose()
packedControlClient = null
const literalPromptCleanup = await connectLocalAgentMux()
await literalPromptCleanup.stopAgent(literalPromptAgent.agentSessionId, literalPromptAgent.run)
await literalPromptCleanup.dispose()

const noStopClient = await connectLocalAgentMux()
const noStopEvents = []
noStopClient.onEvent((event) => noStopEvents.push(event))
const noStop = await noStopClient.createAgent({
  agentSessionId: 'codex-no-stop',
  createOperationId: 'packed-codex-no-stop-create',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  commandOverride: fakeCodex,
  env: { AGENTMUX_FAKE_READY_MODE: 'no-stop' }
})
await reattachAgentWithReplay(noStopClient, noStop.agentSessionId, noStopEvents)
const pendingInitialReadiness = noStopClient.agentSession(noStop.agentSessionId)
  .terminalPromptReadiness
assert.equal(pendingInitialReadiness?.source, 'initial-composer')
assert.equal(pendingInitialReadiness?.readyThroughByte, undefined)
await waitFor('fake Codex waiting before initial composer', () => (
  output(noStopEvents, noStop.run.runId).includes('codex-controlled-ready-pending')
))
assert.equal((await noStopClient.statusAgent(noStop.agentSessionId)).run.acceptedInputBytes, 5)
await assertUnverifiedTerminalSubmission(noStopClient, noStop, 'packed-no-stop-first-unverified', 'original-first-prompt-without-composer')
await assertUnconfirmedTurnKeepsInput(noStopClient, noStop, 'packed-no-stop-next-before-native-ends', 'must-keep-exact-predecessor')
await noStopClient.dispose()

const noStopReconnected = await connectLocalAgentMux()
const noStopReconnectedEvents = []
noStopReconnected.onEvent((event) => noStopReconnectedEvents.push(event))
await noStopReconnected.reattachAgent(noStop.agentSessionId, 0)
assert.equal(
  noStopReconnected.agentSession(noStop.agentSessionId).terminalPromptReadiness?.readyThroughByte,
  undefined
)
await noStopReconnected.writeAgent({ agentSessionId: noStop.agentSessionId, expectedRun: noStopReconnected.agentSession(noStop.agentSessionId).run, data: '\u001d', source: 'user' })
const readyInitialReadiness = await waitFor('post-handshake empty initial composer', () => {
  const readiness = noStopReconnected.agentSession(noStop.agentSessionId).terminalPromptReadiness
  return readiness?.readyThroughByte === undefined ? null : readiness
})
assert.equal(readyInitialReadiness.source, 'initial-composer')
assert.ok(readyInitialReadiness.readyThroughByte > readyInitialReadiness.outputCursorBytes)
const packedPromptCondition7 = agentPromptCondition(noStopReconnected.agentSession(noStop.agentSessionId))
await noStopReconnected.submitAgentPrompt({
    ...packedPromptCondition7,
  agentSessionId: noStop.agentSessionId,
  operationId: 'packed-no-stop-turn-zero',
  prompt: 'turn-zero',
  allowUncertainTurn: true
})
await waitFor('Turn 0 prompt submitted without native Stop', () => (
  output(noStopReconnectedEvents, noStop.run.runId).includes('codex-submit:turn-zero:accepted')
))
const persistedUncertainTurn = (await new AgentMuxFileAgentSessionStore().load()).find(item => item.agentSessionId === noStop.agentSessionId)
assert.equal(persistedUncertainTurn.terminalPromptDelivery.state, 'unverified')
assert.equal(persistedUncertainTurn.terminalPromptDelivery.mode, 'degraded')
assert.equal(persistedUncertainTurn.terminalPromptDelivery.reason, 'turn-end-unconfirmed')
assert.equal(persistedUncertainTurn.terminalPromptDelivery.submissionId, 'packed-no-stop-turn-zero')
await assertUnconfirmedTurnKeepsInput(noStopReconnected, noStop, 'packed-no-stop-second-prompt', 'must-confirm-previous-turn')
await noStopReconnected.stopAgent(noStop.agentSessionId, noStop.run)
await noStopReconnected.dispose()

const handshakeRaceOwner = await connectLocalAgentMux()
const handshakeRaceEvents = []
handshakeRaceOwner.onEvent((event) => handshakeRaceEvents.push(event))
const handshakeRaceCreate = handshakeRaceOwner.createAgent({
  agentSessionId: 'codex-handshake-race',
  createOperationId: 'packed-codex-handshake-race-create',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  commandOverride: fakeCodex,
  env: {
    AGENTMUX_FAKE_READY_MODE: 'no-stop',
    AGENTMUX_FAKE_HANDSHAKE_QUERY_DELAY_MS: '300'
  }
})
const handshakeRaceStore = new AgentMuxFileAgentSessionStore()
await waitFor('handshake race lifecycle commit', async () => (
  (await handshakeRaceStore.load()).some((session) => (
    session.agentSessionId === 'codex-handshake-race'
  ))
))
const handshakeRaceContenderPromise = connectLocalAgentMux()
const [handshakeRace, handshakeRaceContender] = await Promise.all([
  handshakeRaceCreate,
  handshakeRaceContenderPromise
])
assert.equal(handshakeRace.terminalHandshake?.acknowledged, true)
assert.deepEqual(
  handshakeRaceContender.agentSession(handshakeRace.agentSessionId).terminalHandshake,
  handshakeRaceOwner.agentSession(handshakeRace.agentSessionId).terminalHandshake
)
assert.equal((await handshakeRaceOwner.statusAgent(handshakeRace.agentSessionId)).run.acceptedInputBytes, 5)
await reattachAgentWithReplay(handshakeRaceOwner, handshakeRace.agentSessionId, handshakeRaceEvents)
await waitFor('handshake race controlled composer pending', () => (
  output(handshakeRaceEvents, handshakeRace.run.runId).includes('codex-controlled-ready-pending')
))
await handshakeRaceOwner.writeAgent({ agentSessionId: handshakeRace.agentSessionId, expectedRun: handshakeRaceOwner.agentSession(handshakeRace.agentSessionId).run, data: '\u001d', source: 'user' })
await waitFor('handshake race observer adoption', () => (
  handshakeRaceOwner.agentSession(handshakeRace.agentSessionId)
    .terminalPromptReadiness?.readyThroughByte ?? null
))
await handshakeRaceOwner.stopAgent(handshakeRace.agentSessionId, handshakeRace.run)
await handshakeRaceContender.dispose()
await handshakeRaceOwner.dispose()

const initialAssistantClient = await connectLocalAgentMux()
const initialAssistantEvents = []
initialAssistantClient.onEvent((event) => initialAssistantEvents.push(event))
const initialAssistant = await initialAssistantClient.createAgent({
  agentSessionId: 'codex-initial-assistant-marker',
  createOperationId: 'packed-codex-initial-assistant-create',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  commandOverride: fakeCodex,
  env: { AGENTMUX_FAKE_READY_MODE: 'no-stop-assistant' }
})
await reattachAgentWithReplay(initialAssistantClient, initialAssistant.agentSessionId, initialAssistantEvents)
await waitFor('assistant marker without initial composer', () => (
  output(initialAssistantEvents, initialAssistant.run.runId)
    .includes('codex-assistant-marker-without-composer')
))
await new Promise((resolve) => setTimeout(resolve, 150))
assert.equal(
  initialAssistantClient.agentSession(initialAssistant.agentSessionId)
    .terminalPromptReadiness?.readyThroughByte,
  undefined
)
await assertUnverifiedTerminalSubmission(initialAssistantClient, initialAssistant, 'packed-initialAssistant-unverified', 'unverified-before-real-frame')
await assertUnconfirmedTurnKeepsInput(initialAssistantClient, initialAssistant, 'packed-initial-assistant-too-early', 'must-not-reach-pty')
await initialAssistantClient.writeAgent({ agentSessionId: initialAssistant.agentSessionId, expectedRun: initialAssistantClient.agentSession(initialAssistant.agentSessionId).run, data: '\u001d', source: 'user' })
await waitFor('real initial composer after misleading assistant marker', () => (
  initialAssistantClient.agentSession(initialAssistant.agentSessionId)
    .terminalPromptReadiness?.readyThroughByte ?? null
))
await initialAssistantClient.stopAgent(initialAssistant.agentSessionId, initialAssistant.run)
await initialAssistantClient.dispose()

const preHandshakeComposerClient = await connectLocalAgentMux()
const preHandshakeComposerEvents = []
preHandshakeComposerClient.onEvent((event) => preHandshakeComposerEvents.push(event))
const preHandshakeComposer = await preHandshakeComposerClient.createAgent({
  agentSessionId: 'codex-pre-handshake-composer',
  createOperationId: 'packed-codex-pre-handshake-composer-create',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  commandOverride: fakeCodex,
  env: { AGENTMUX_FAKE_READY_MODE: 'pre-handshake-composer' }
})
await reattachAgentWithReplay(preHandshakeComposerClient, preHandshakeComposer.agentSessionId, preHandshakeComposerEvents)
await waitFor('ordinary output after pre-handshake composer', () => (
  output(preHandshakeComposerEvents, preHandshakeComposer.run.runId)
    .includes('codex-post-handshake-status-only')
))
assert.equal(
  preHandshakeComposerClient.agentSession(preHandshakeComposer.agentSessionId)
    .terminalPromptReadiness?.readyThroughByte,
  undefined
)
await assertUnverifiedTerminalSubmission(preHandshakeComposerClient, preHandshakeComposer, 'packed-preHandshakeComposer-unverified', 'unverified-before-real-frame')
await assertUnconfirmedTurnKeepsInput(preHandshakeComposerClient, preHandshakeComposer, 'packed-pre-handshake-composer-too-early', 'must-require-post-handshake-frame')
await preHandshakeComposerClient.writeAgent({ agentSessionId: preHandshakeComposer.agentSessionId, expectedRun: preHandshakeComposerClient.agentSession(preHandshakeComposer.agentSessionId).run, data: '\u001d', source: 'user' })
await waitFor('new complete composer frame after handshake boundary', () => (
  preHandshakeComposerClient.agentSession(preHandshakeComposer.agentSessionId)
    .terminalPromptReadiness?.readyThroughByte ?? null
))
await preHandshakeComposerClient.stopAgent(
  preHandshakeComposer.agentSessionId,
  preHandshakeComposer.run
)
await preHandshakeComposerClient.dispose()

const promptedNoStopClient = await connectLocalAgentMux()
const promptedNoStopEvents = []
promptedNoStopClient.onEvent((event) => promptedNoStopEvents.push(event))
const promptedNoStop = await promptedNoStopClient.createAgent({
  agentSessionId: 'codex-prompted-no-stop',
  createOperationId: 'packed-codex-prompted-no-stop-create',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  injectAgentMuxGuide: true,
  commandOverride: fakeCodex,
  env: { ...nativeRecordEnv, AGENTMUX_FAKE_READY_MODE: 'no-stop' }
})
await reattachAgentWithReplay(promptedNoStopClient, promptedNoStop.agentSessionId, promptedNoStopEvents)
await waitFor('prompted Run waiting before composer', () => (
  output(promptedNoStopEvents, promptedNoStop.run.runId)
    .includes('codex-controlled-ready-pending')
))
assert.equal(
  promptedNoStopClient.agentSession(promptedNoStop.agentSessionId).terminalPromptReadiness,
  undefined
)
await promptedNoStopClient.writeAgent({ agentSessionId: promptedNoStop.agentSessionId, expectedRun: promptedNoStopClient.agentSession(promptedNoStop.agentSessionId).run, data: '\u001d', source: 'user' })
await waitFor('prompted Run empty composer', () => (
  output(promptedNoStopEvents, promptedNoStop.run.runId).includes('codex-composer-ready-frame')
))
await assertUnconfirmedTurnKeepsInput(promptedNoStopClient, promptedNoStop, 'packed-prompted-no-stop-submit', 'must-wait-for-native-stop')
assert.equal(
  promptedNoStopClient.agentSession(promptedNoStop.agentSessionId).terminalPromptReadiness,
  undefined
)
await promptedNoStopClient.stopAgent(promptedNoStop.agentSessionId, promptedNoStop.run)
await promptedNoStopClient.dispose()

const argsPromptClient = await connectLocalAgentMux()
const argsPromptEvents = []
argsPromptClient.onEvent((event) => argsPromptEvents.push(event))
const argsPrompt = await argsPromptClient.createAgent({
  agentSessionId: 'codex-args-prompt-no-stop',
  createOperationId: 'packed-codex-args-prompt-no-stop-create',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  args: ['already-delivered-through-provider-args'],
  commandOverride: fakeCodex,
  env: { ...nativeRecordEnv, AGENTMUX_FAKE_READY_MODE: 'no-stop' }
})
await reattachAgentWithReplay(argsPromptClient, argsPrompt.agentSessionId, argsPromptEvents)
await waitFor('args-prompt Run waiting before composer', () => (
  output(argsPromptEvents, argsPrompt.run.runId).includes('codex-controlled-ready-pending')
))
assert.equal(
  argsPromptClient.agentSession(argsPrompt.agentSessionId).terminalPromptReadiness,
  undefined
)
await argsPromptClient.writeAgent({ agentSessionId: argsPrompt.agentSessionId, expectedRun: argsPromptClient.agentSession(argsPrompt.agentSessionId).run, data: '\u001d', source: 'user' })
await waitFor('args-prompt Run empty composer', () => (
  output(argsPromptEvents, argsPrompt.run.runId).includes('codex-composer-ready-frame')
))
await assertUnconfirmedTurnKeepsInput(argsPromptClient, argsPrompt, 'packed-args-prompt-no-stop-submit', 'must-wait-for-native-stop')
await argsPromptClient.stopAgent(argsPrompt.agentSessionId, argsPrompt.run)
await argsPromptClient.dispose()

const staleHookOwner = await connectLocalAgentMux()
const staleHookEvents = []
staleHookOwner.onEvent((event) => staleHookEvents.push(event))
const staleHookSession = await staleHookOwner.createAgent({
  agentSessionId: 'codex-stale-hook-owner',
  createOperationId: 'packed-codex-stale-hook-owner-create',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  commandOverride: fakeCodex,
  env: { ...nativeRecordEnv, AGENTMUX_FAKE_READY_MODE: 'before' }
})
const staleHookAttachment = await staleHookOwner.reattachAgent(
  staleHookSession.agentSessionId,
  0
)
const firstNativeReadiness = await waitFor('first native Stop readiness', () => {
  const readiness = staleHookOwner.agentSession(staleHookSession.agentSessionId)
    .terminalPromptReadiness
  return readiness?.source === 'native-stop' && readiness.readyThroughByte !== undefined
    ? readiness
    : null
})
// A native Stop can reach its Hook owner before the other client commits the
// input receipt. Observe the Stop independently, then read the original operation.
async function assertHookReceipt({ operationId, prompt }, previousStop, nextStop, startByte) {
  const { agentSessionId, run } = staleHookSession
  const key = { kind: 'prompt', agentSessionId, expectedRun: run, submissionId: operationId }
  const record = await staleHookOwner.inspectAgentPromptSubmission(key)
  assert.equal(record?.agentSessionId, agentSessionId)
  assert.equal(record.admission.submissionId, operationId)
  assert.deepEqual(record.run, run)
  assert.deepEqual(record.admission.inputKey, key)
  assert.equal(record.admission.acknowledged, true)
  assert.equal(record.admission.intent.prompt, prompt)
  const plan = staleHookOwner.providers.get('codex').planPromptInput(prompt)
  assert.equal(plan.kind, 'render-then-submit')
  const phases = record.terminalPromptSubmission
  assert.deepEqual(phases.run, run)
  assert.equal(phases.readinessEvidence.id, previousStop.id)
  assert.equal(record.admission.operationId, phases.payload.operationId)
  const endByte = assertTerminalPhases(phases, operationId, plan, startByte)

  const refreshed = await staleHookOwner.refreshAgentSession(agentSessionId, run)
  assert.deepEqual(refreshed.run, run)
  assert.equal(refreshed.terminalPromptReadiness.id, nextStop.id)
  assert.deepEqual(refreshed.terminalPromptSubmission, phases)
  assert.deepEqual(staleHookOwner.agentSession(agentSessionId).terminalPromptSubmission, phases)
  return endByte
}

const staleHookContender = await connectLocalAgentMux()
const hookBefore = (await staleHookContender.statusAgent(staleHookSession.agentSessionId)).run
assert.equal(hookBefore.runId, staleHookSession.run.runId)
const packedPromptCondition13 = agentPromptCondition(staleHookContender.agentSession(staleHookSession.agentSessionId))
const firstHookInput = {
  ...packedPromptCondition13, execution: 'immediate',
  agentSessionId: staleHookSession.agentSessionId,
  operationId: 'packed-stale-hook-owner-submit',
  prompt: 'cross-client-hook'
}
await staleHookContender.submitAgentPrompt(firstHookInput)
const secondNativeReadiness = await waitFor('stale Hook owner adopts next native Stop', () => {
  const readiness = staleHookOwner.agentSession(staleHookSession.agentSessionId)
    .terminalPromptReadiness
  return (
    readiness?.source === 'native-stop' &&
    readiness.id !== firstNativeReadiness.id &&
    readiness.readyThroughByte !== undefined
  ) ? readiness : null
})
assert.notEqual(secondNativeReadiness.id, firstNativeReadiness.id)
const staleHookOutput = staleHookAttachment.attachment.replay
  .map((event) => event.data).join('') + output(staleHookEvents, staleHookSession.run.runId)
assert.equal(
  staleHookOutput.match(/codex-submit:cross-client-hook:accepted/gu)?.length ?? 0,
  1
)
const firstHookEnd = await assertHookReceipt(firstHookInput, firstNativeReadiness, secondNativeReadiness, hookBefore.acceptedInputBytes)
const packedPromptCondition14 = agentPromptCondition(staleHookContender.agentSession(staleHookSession.agentSessionId))
const secondHookInput = {
  ...packedPromptCondition14, execution: 'immediate',
  agentSessionId: staleHookSession.agentSessionId,
  operationId: 'packed-stale-hook-contender-second-submit',
  prompt: 'cross-client-hook-second'
}
await staleHookContender.submitAgentPrompt(secondHookInput)
const thirdNativeReadiness = await waitFor('long-lived contender observes the next Stop', () => {
  const readiness = staleHookOwner.agentSession(staleHookSession.agentSessionId)
    .terminalPromptReadiness
  return (
    readiness?.source === 'native-stop' &&
    readiness.id !== secondNativeReadiness.id &&
    readiness.readyThroughByte !== undefined
  ) ? readiness : null
})
assert.notEqual(thirdNativeReadiness.id, secondNativeReadiness.id)
const staleHookFinalOutput = staleHookAttachment.attachment.replay
  .map((event) => event.data).join('') + output(staleHookEvents, staleHookSession.run.runId)
assert.equal(
  staleHookFinalOutput.match(/codex-submit:cross-client-hook-second:accepted/gu)?.length ?? 0,
  1
)
const secondHookEnd = await assertHookReceipt(secondHookInput, secondNativeReadiness, thirdNativeReadiness, firstHookEnd)
const hookAfter = (await staleHookContender.statusAgent(staleHookSession.agentSessionId)).run
assert.equal(hookAfter.runId, hookBefore.runId)
assert.equal(hookAfter.pid, hookBefore.pid)
assert.equal(hookAfter.acceptedInputBytes, secondHookEnd)
const hookRecord = join(nativeRecordEnv.AGENTMUX_FAKE_NATIVE_RECORD_DIRECTORY, `rollout-${staleHookSession.agentSessionId}.jsonl`)
const hookInputs = readFileSync(hookRecord, 'utf8').trimEnd().split('\n')
  .map(line => JSON.parse(line))
  .filter(row => row.type === 'response_item' && row.payload.role === 'user')
  .map(row => row.payload.content)
assert.deepEqual(hookInputs, [firstHookInput, secondHookInput].map(({ prompt }) => [{ type: 'input_text', text: prompt }]))
await staleHookContender.dispose()
await staleHookOwner.stopAgent(staleHookSession.agentSessionId, staleHookSession.run)
await staleHookOwner.dispose()

await assertMissingComposerDoesNotBlockHealthyRuns()

const afterCursorStore = new AgentMuxFileAgentSessionStore()
const afterCursorClient = await connectLocalAgentMux({ store: afterCursorStore })
const afterCursorEvents = []
afterCursorClient.onEvent((event) => afterCursorEvents.push(event))
const afterCursor = await afterCursorClient.createAgent({
  agentSessionId: 'codex-frame-after-cursor',
  createOperationId: 'packed-codex-after-create',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  commandOverride: fakeCodex,
  env: { ...nativeRecordEnv, AGENTMUX_FAKE_READY_MODE: 'after' }
})
await reattachAgentWithReplay(afterCursorClient, afterCursor.agentSessionId, afterCursorEvents)
const pendingAfterCursor = await waitFor('native Stop boundary before composer frame', () => (
  afterCursorClient.agentSession(afterCursor.agentSessionId).terminalPromptReadiness?.source === 'native-stop'
    ? afterCursorClient.agentSession(afterCursor.agentSessionId).terminalPromptReadiness
    : null
))
assert.equal(pendingAfterCursor.source, 'native-stop')
assert.equal(pendingAfterCursor.readyThroughByte, undefined)
await waitFor('after-cursor fake control readiness', () => (
  output(afterCursorEvents, afterCursor.run.runId)
    .includes('codex-controlled-ready-pending')
))
await afterCursorClient.writeAgent({ agentSessionId: afterCursor.agentSessionId, expectedRun: afterCursorClient.agentSession(afterCursor.agentSessionId).run, data: '\u001d', source: 'user' })
const readyAfterCursor = await waitFor('composer frame after captured Stop cursor', () => {
  const readiness = afterCursorClient.agentSession(afterCursor.agentSessionId).terminalPromptReadiness
  return readiness?.readyThroughByte === undefined ? null : readiness
})
assert.ok(readyAfterCursor.readyThroughByte > readyAfterCursor.outputCursorBytes)
const afterCursorContender = await connectLocalAgentMux()
const packedPromptCondition17 = agentPromptCondition(afterCursorContender.agentSession(afterCursor.agentSessionId))
const packedPromptCondition16 = agentPromptCondition(afterCursorClient.agentSession(afterCursor.agentSessionId))
const nativeStopConcurrentBefore = await afterCursorClient.statusAgent(afterCursor.agentSessionId)
const nativeStopPrompts = ['native-stop-owner', 'native-stop-contender']
const nativeStopOwnerInput = {
  ...packedPromptCondition16, execution: 'immediate', agentSessionId: afterCursor.agentSessionId,
  operationId: 'packed-after-owner', prompt: nativeStopPrompts[0]
}
const nativeStopContenderInput = {
  ...packedPromptCondition17, execution: 'immediate', agentSessionId: afterCursor.agentSessionId,
  operationId: 'packed-after-contender', prompt: nativeStopPrompts[1]
}
const nativeStopConcurrentResults = await competeDuringHeldPromptScope(afterCursorStore,
  () => afterCursorClient.submitAgentPrompt(nativeStopOwnerInput),
  () => afterCursorContender.submitAgentPrompt(nativeStopContenderInput))
assert.equal(nativeStopConcurrentResults.filter(result => result.status === 'fulfilled').length, 1)
assert.equal(nativeStopConcurrentResults.filter(result => result.status === 'rejected').length, 1)
const nativeStopFailure = nativeStopConcurrentResults.find(result => result.status === 'rejected')
assert.equal(nativeStopFailure.reason.code, 'AGENT_PROMPT_SUBMISSION_BUSY')
await assertFrozenPromptKeepsInput(afterCursorContender, afterCursor, nativeStopContenderInput)
const nativeStopWinner = nativeStopPrompts[nativeStopConcurrentResults.findIndex(result => result.status === 'fulfilled')]
const nativeStopConcurrentAfter = await afterCursorClient.statusAgent(afterCursor.agentSessionId)
assert.equal(nativeStopConcurrentAfter.run.runId, nativeStopConcurrentBefore.run.runId)
assert.equal(nativeStopConcurrentAfter.run.state, 'running')
assert.equal(nativeStopConcurrentAfter.run.acceptedInputBytes, nativeStopConcurrentBefore.run.acceptedInputBytes + codexPayloadBytes(nativeStopWinner) + 1)
await waitFor('exactly one native Stop concurrent prompt delivered', () => (
  output(afterCursorEvents, afterCursor.run.runId).includes(`codex-submit:${nativeStopWinner}:accepted`)
))
assert.equal((output(afterCursorEvents, afterCursor.run.runId).match(/codex-submit:native-stop-(?:owner|contender):accepted/gu) ?? []).length, 1)
await waitFor('new native Stop after concurrent prompt', () => {
  const readiness = afterCursorClient.agentSession(afterCursor.agentSessionId).terminalPromptReadiness
  return readiness?.source === 'native-stop' && readiness.id !== readyAfterCursor.id &&
    output(afterCursorEvents, afterCursor.run.runId).split('codex-controlled-ready-pending').length === 3
})
await afterCursorClient.writeAgent({ agentSessionId: afterCursor.agentSessionId, expectedRun: afterCursor.run, data: '\u001d', source: 'user' })
await waitFor('next complete composer before explicit exit', () => (
  afterCursorClient.agentSession(afterCursor.agentSessionId).terminalPromptReadiness?.readyThroughByte !== undefined
))
await afterCursorClient.submitAgentPrompt({
  ...agentPromptCondition(afterCursorClient.agentSession(afterCursor.agentSessionId)), execution: 'immediate',
  agentSessionId: afterCursor.agentSessionId, operationId: 'packed-after-exit', prompt: 'exit'
})
await waitFor('after-cursor fake Codex exit', async () => (
  (await afterCursorClient.statusAgent(afterCursor.agentSessionId)).run.state === 'exited'
))
const nativeStopExit = await afterCursorClient.statusAgent(afterCursor.agentSessionId)
assert.equal(nativeStopExit.run.runId, afterCursor.run.runId)
assert.equal(nativeStopExit.run.acceptedInputBytes, nativeStopConcurrentAfter.run.acceptedInputBytes + 1 + codexPayloadBytes('exit') + 1)
assert.equal((output(afterCursorEvents, afterCursor.run.runId).match(/codex-submit:exit:accepted/gu) ?? []).length, 1)
await afterCursorContender.dispose()
await afterCursorClient.stopAgent(afterCursor.agentSessionId, afterCursor.run)
await afterCursorClient.dispose()

const assistantMarkerClient = await connectLocalAgentMux()
const assistantMarkerEvents = []
assistantMarkerClient.onEvent((event) => assistantMarkerEvents.push(event))
const assistantMarker = await assistantMarkerClient.createAgent({
  agentSessionId: 'codex-assistant-marker',
  createOperationId: 'packed-codex-assistant-marker-create',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  commandOverride: fakeCodex,
  env: { ...nativeRecordEnv, AGENTMUX_FAKE_READY_MODE: 'after-assistant' }
})
const assistantMarkerAttachment = await assistantMarkerClient.reattachAgent(
  assistantMarker.agentSessionId,
  0
)
const assistantMarkerReplay = assistantMarkerAttachment.attachment.replay
  .map((event) => event.data)
  .join('')
const assistantMarkerReadiness = await waitFor('Stop with assistant marker but no composer', () => (
  assistantMarkerClient.agentSession(assistantMarker.agentSessionId)
    .terminalPromptReadiness?.source === 'native-stop'
    ? assistantMarkerClient.agentSession(assistantMarker.agentSessionId).terminalPromptReadiness
    : null
))
assert.equal(assistantMarkerReadiness.source, 'native-stop')
assert.equal(assistantMarkerReadiness.readyThroughByte, undefined)
await new Promise((resolve) => setTimeout(resolve, 150))
assert.equal(
  assistantMarkerClient.agentSession(assistantMarker.agentSessionId)
    .terminalPromptReadiness?.readyThroughByte,
  undefined
)
await waitFor('assistant-marker fake control readiness', () => (
  `${assistantMarkerReplay}${output(assistantMarkerEvents, assistantMarker.run.runId)}`
    .includes('codex-controlled-ready-pending')
))
await assistantMarkerClient.writeAgent({ agentSessionId: assistantMarker.agentSessionId, expectedRun: assistantMarkerClient.agentSession(assistantMarker.agentSessionId).run, data: '\u001d', source: 'user' })
await waitFor('real composer after misleading assistant marker', () => (
  assistantMarkerClient.agentSession(assistantMarker.agentSessionId)
    .terminalPromptReadiness?.readyThroughByte ?? null
))
await assistantMarkerClient.stopAgent(assistantMarker.agentSessionId, assistantMarker.run)
await assistantMarkerClient.dispose()

const concurrentStore = new AgentMuxFileAgentSessionStore()
const concurrentOwner = await connectLocalAgentMux({ store: concurrentStore })
const concurrent = await concurrentOwner.createAgent({
  agentSessionId: 'codex-concurrent-stop',
  createOperationId: 'packed-codex-concurrent-create',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: process.cwd(),
  commandOverride: fakeCodex,
  env: { AGENTMUX_FAKE_READY_MODE: 'no-stop' }
})
await waitFor('concurrent initial composer pending', async () => (
  (await concurrentOwner.readRunReplay(concurrent.run, 0)).replay
    .some((event) => event.data.includes('codex-controlled-ready-pending'))
))
await concurrentOwner.writeAgent({ agentSessionId: concurrent.agentSessionId, expectedRun: concurrentOwner.agentSession(concurrent.agentSessionId).run, data: '\u001d', source: 'user' })
await waitFor('concurrent prompt ready initial epoch', () => (
  concurrentOwner.agentSession(concurrent.agentSessionId)
    .terminalPromptReadiness?.readyThroughByte !== undefined
))
assert.equal(
  concurrentOwner.agentSession(concurrent.agentSessionId).terminalPromptReadiness?.source,
  'initial-composer'
)
const concurrentContender = await connectLocalAgentMux()
const packedPromptCondition20 = agentPromptCondition(concurrentContender.agentSession(concurrent.agentSessionId))
const packedPromptCondition19 = agentPromptCondition(concurrentOwner.agentSession(concurrent.agentSessionId))
const concurrentBefore = await concurrentOwner.statusAgent(concurrent.agentSessionId)
const concurrentOwnerInput = {
  ...packedPromptCondition19, agentSessionId: concurrent.agentSessionId,
  operationId: 'packed-concurrent-owner', prompt: 'owner-wins-or-loses', allowUncertainTurn: true
}
const concurrentContenderInput = {
  ...packedPromptCondition20, agentSessionId: concurrent.agentSessionId,
  operationId: 'packed-concurrent-contender', prompt: 'contender-wins-or-loses', allowUncertainTurn: true
}
const concurrentResults = await competeDuringHeldPromptScope(concurrentStore,
  () => concurrentOwner.submitAgentPrompt(concurrentOwnerInput),
  () => concurrentContender.submitAgentPrompt(concurrentContenderInput))
assert.equal(concurrentResults.filter((result) => result.status === 'fulfilled').length, 1)
const concurrentFailure = concurrentResults.find((result) => result.status === 'rejected')
assert.equal(concurrentFailure?.reason?.code, 'AGENT_PROMPT_SUBMISSION_BUSY')
await assertFrozenPromptKeepsInput(concurrentContender, concurrent, concurrentContenderInput)
assert.equal(concurrentResults.filter(result => result.status === 'rejected').length, 1)
const concurrentWinner = concurrentResults[0].status === 'fulfilled' ? 'owner-wins-or-loses' : 'contender-wins-or-loses'
const concurrentAfter = await concurrentOwner.statusAgent(concurrent.agentSessionId)
assert.equal(concurrentAfter.run.runId, concurrentBefore.run.runId)
assert.equal(concurrentAfter.run.pid, concurrentBefore.run.pid)
assert.equal(concurrentAfter.run.state, 'running')
assert.equal(concurrentAfter.run.acceptedInputBytes, concurrentBefore.run.acceptedInputBytes + codexPayloadBytes(concurrentWinner) + 1)

const concurrentReplay = await concurrentOwner.reattachAgent(concurrent.agentSessionId, 0)
const concurrentOutput = concurrentReplay.attachment.replay.map((event) => event.data).join('')
assert.equal(
  (concurrentOutput.match(/codex-submit:(?:owner|contender)-wins-or-loses:accepted/gu) ?? []).length,
  1
)
await concurrentContender.dispose()
await concurrentOwner.stopAgent(concurrent.agentSessionId, concurrent.run)
await concurrentOwner.dispose()

const promptCrashWorker = spawnOwned(process.execPath, [promptCrashFixture], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AGENTMUX_FAKE_CODEX: fakeCodex }
})
const promptCrashCheckpoint = await firstJsonLine(promptCrashWorker, 'prompt crash worker')
assert.equal(promptCrashCheckpoint.type, 'prompt-payload-acknowledged-before-submit')
const crashPayloadEnd = 6 + codexPayloadBytes('crash-between-phases')
assert.deepEqual(promptCrashCheckpoint.payloadRange, {
  startByte: 6,
  endByte: crashPayloadEnd
})
assert.deepEqual(promptCrashCheckpoint.submitRange, {
  startByte: crashPayloadEnd,
  endByte: crashPayloadEnd + 1
})
const [promptCrashCode] = await once(promptCrashWorker, 'exit')
assert.equal(promptCrashCode, 91)

const promptRecovered = await connectLocalAgentMux()
const promptRecoveredEvents = []
promptRecovered.onEvent((event) => promptRecoveredEvents.push(event))
const promptRecoveredAttachment = await promptRecovered.reattachAgent(
  promptCrashCheckpoint.agentSessionId,
  0
)
assert.equal(
  promptRecovered.agentSession(promptCrashCheckpoint.agentSessionId)
    .terminalPromptSubmission?.readinessEvidence?.source,
  'initial-composer'
)
const replacementReadiness = await waitFor('native Stop replaces crash submission readiness', () => {
  const readiness = promptRecovered.agentSession(promptCrashCheckpoint.agentSessionId)
    .terminalPromptReadiness
  return readiness?.source === 'native-stop' ? readiness : null
})
assert.equal(replacementReadiness.readyThroughByte, undefined)
await promptRecovered.submitAgentPrompt({
    ...promptCrashCheckpoint.promptCondition,
  agentSessionId: promptCrashCheckpoint.agentSessionId,
  operationId: promptCrashCheckpoint.operationId,
  prompt: 'crash-between-phases'
})
// 崩在 CAS 落盘之后，所以 submit 字节早在崩溃前就投给 ctxmux 了——那行 accepted 落在 replay 里，
// 重连后的事件流不会再出一次。只看新事件必然空等到超时，得和 1566 一样把 replay 一起算进来。
// 这条同时守住「不重发」：幂等重放若真的二次投递，下面 accepted 的计数就会变成 2。
await waitFor('crash-recovered prompt submit phase', () => (
  (
    promptRecoveredAttachment.attachment.replay.map((event) => event.data).join('') +
    output(promptRecoveredEvents, promptCrashCheckpoint.runId)
  ).includes('codex-submit:crash-between-phases:accepted')
))
const promptRecoveryOutput = promptRecoveredAttachment.attachment.replay
  .map((event) => event.data).join('') + output(promptRecoveredEvents, promptCrashCheckpoint.runId)
assert.equal(
  promptRecoveryOutput.match(/codex-composer-rendered:20/gu)?.length ?? 0,
  1
)
assert.equal(
  promptRecoveryOutput.match(/codex-submit:crash-between-phases:accepted/gu)?.length ?? 0,
  1
)
assert.equal(
  promptRecovered.agentSession(promptCrashCheckpoint.agentSessionId)
    .terminalPromptSubmission?.submit.acknowledged,
  true
)
await promptRecovered.stopAgent(
  promptCrashCheckpoint.agentSessionId,
  { runId: promptCrashCheckpoint.runId }
)
await promptRecovered.dispose()

const promptSubmitBeforeAckCrashWorker = spawnOwned(process.execPath, [promptCrashFixture], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    AGENTMUX_FAKE_CODEX: fakeCodex,
    AGENTMUX_PROMPT_CRASH_POINT: 'submit-before-store-ack'
  }
})
const promptSubmitBeforeAckCrashCheckpoint = await firstJsonLine(
  promptSubmitBeforeAckCrashWorker,
  'prompt submit before-ack crash worker'
)
assert.equal(
  promptSubmitBeforeAckCrashCheckpoint.type,
  'prompt-submit-applied-before-store-ack'
)
assert.deepEqual(promptSubmitBeforeAckCrashCheckpoint.submitRange, {
  startByte: crashPayloadEnd,
  endByte: crashPayloadEnd + 1
})
const [promptSubmitBeforeAckCrashCode] = await once(promptSubmitBeforeAckCrashWorker, 'exit')
assert.equal(promptSubmitBeforeAckCrashCode, 93)

const promptSubmitBeforeAckRecovered = await connectLocalAgentMux()
const promptSubmitBeforeAckRecoveredEvents = []
promptSubmitBeforeAckRecovered.onEvent((event) => {
  promptSubmitBeforeAckRecoveredEvents.push(event)
})
const promptSubmitBeforeAckRecoveredAttachment = await promptSubmitBeforeAckRecovered.reattachAgent(
  promptSubmitBeforeAckCrashCheckpoint.agentSessionId,
  0
)
const promptSubmitBeforeAckSubmission = promptSubmitBeforeAckRecovered.agentSession(
  promptSubmitBeforeAckCrashCheckpoint.agentSessionId
).terminalPromptSubmission
// 崩在那唯一一次 CAS 之前，所以两个受据都还没落盘。payload 受据不再单独整写一次 CAS
// （client.ts:2776-2781 提前 return，随 submit 受据一次落盘），「payload 已 ack、submit 还没」
// 这个中间持久态已不存在——恢复端只能从 ctxmux 的 acceptedInputBytes 重推，就是下面那条。
assert.equal(promptSubmitBeforeAckSubmission?.payload.acknowledged, false)
assert.equal(promptSubmitBeforeAckSubmission?.submit.acknowledged, false)
assert.equal(
  (await promptSubmitBeforeAckRecovered.statusAgent(
    promptSubmitBeforeAckCrashCheckpoint.agentSessionId
  )).run.acceptedInputBytes,
  promptSubmitBeforeAckCrashCheckpoint.submitRange.endByte
)
await promptSubmitBeforeAckRecovered.submitAgentPrompt({
    ...promptSubmitBeforeAckCrashCheckpoint.promptCondition,
  agentSessionId: promptSubmitBeforeAckCrashCheckpoint.agentSessionId,
  operationId: promptSubmitBeforeAckCrashCheckpoint.operationId,
  prompt: 'crash-between-phases'
})
await waitFor('submit-before-ack crash output settles', () => (
  (
    promptSubmitBeforeAckRecoveredAttachment.attachment.replay
      .map((event) => event.data).join('') +
    output(promptSubmitBeforeAckRecoveredEvents, promptSubmitBeforeAckCrashCheckpoint.runId)
  ).includes('codex-submit:crash-between-phases:accepted')
))
const promptSubmitBeforeAckRecoveryOutput = promptSubmitBeforeAckRecoveredAttachment.attachment.replay
  .map((event) => event.data).join('') +
  output(promptSubmitBeforeAckRecoveredEvents, promptSubmitBeforeAckCrashCheckpoint.runId)
assert.equal(
  promptSubmitBeforeAckRecoveryOutput.match(/codex-composer-rendered:20/gu)?.length ?? 0,
  1
)
assert.equal(
  promptSubmitBeforeAckRecoveryOutput.match(/codex-submit:crash-between-phases:accepted/gu)?.length ?? 0,
  1
)
assert.equal(
  promptSubmitBeforeAckRecovered.agentSession(promptSubmitBeforeAckCrashCheckpoint.agentSessionId)
    .terminalPromptSubmission?.submit.acknowledged,
  true
)
assert.equal(
  (await promptSubmitBeforeAckRecovered.statusAgent(
    promptSubmitBeforeAckCrashCheckpoint.agentSessionId
  )).run.acceptedInputBytes,
  promptSubmitBeforeAckCrashCheckpoint.submitRange.endByte
)
assert.equal(
  (await promptSubmitBeforeAckRecovered.sessionTimeline(
    promptSubmitBeforeAckCrashCheckpoint.agentSessionId
  )).items.filter((item) => (
    item.kind === 'user_message' && item.content === 'crash-between-phases'
  )).length,
  1
)
await promptSubmitBeforeAckRecovered.stopAgent(
  promptSubmitBeforeAckCrashCheckpoint.agentSessionId,
  { runId: promptSubmitBeforeAckCrashCheckpoint.runId }
)
await promptSubmitBeforeAckRecovered.dispose()

const interactionCrashWorker = spawnOwned(process.execPath, [interactionCrashFixture], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AGENTMUX_FAKE_CODEX: fakeCodex }
})
const interactionCrashCheckpoint = await firstJsonLine(
  interactionCrashWorker,
  'interaction response crash worker'
)
assert.equal(interactionCrashCheckpoint.type, 'interaction-callback-written-before-store-ack')
const [interactionCrashCode] = await once(interactionCrashWorker, 'exit')
assert.equal(interactionCrashCode, 94)

const interactionRecovered = await connectLocalAgentMux()
const { receipt, inputCursor } = interactionCrashCheckpoint
const recoveredInteractionSession = interactionRecovered.agentSession(receipt.agentSessionId)
assert.deepEqual(recoveredInteractionSession.run, receipt.run)
assert.deepEqual(recoveredInteractionSession.nativeHandle, receipt.nativeHandle)
const recoveredInteractionRun = await interactionRecovered.statusAgent(receipt.agentSessionId)
assert.equal(recoveredInteractionRun.run.state, 'exited')
assert.equal(recoveredInteractionRun.run.exitCode, 0)
assert.equal(recoveredInteractionRun.run.acceptedInputBytes, inputCursor)
const recoveredDecision = await interactionRecovered.inspectAgentInteractionOperation({
  agentSessionId: receipt.agentSessionId, operationId: receipt.operationId
})
assert.equal(receipt.delivery, 'unknown')
assert.deepEqual(recoveredDecision, receipt)
const retained = recoveredInteractionSession.pendingInteraction
assert.equal(retained.request.id, receipt.expectedRequest.id)
assert.equal(retained.request.permissionHook.response.delivery, 'unknown')
assert.equal(retained.request.permissionHook.response.operationId, receipt.operationId)
assert.ok(agentInteractionResponseUnavailableReason(retained))
await assert.rejects(interactionRecovered.respondAgentInteraction({
  agentSessionId: receipt.agentSessionId, operationId: receipt.operationId, expectedRun: receipt.run,
  expectedRequest: receipt.expectedRequest, response: receipt.response
}), { code: 'AGENT_INTERACTION_UNCONFIRMED' })
assert.equal((await interactionRecovered.statusAgent(receipt.agentSessionId)).run.acceptedInputBytes, inputCursor)
await interactionRecovered.stopAgent(receipt.agentSessionId, receipt.run)
await interactionRecovered.dispose()

const acpStore = new AgentMuxFileAgentSessionStore()
const acpSession = {
  kind: 'agent',
  agentSessionId: 'acp-semantic',
  providerId: 'codex',
  executorId: 'codex',
  hostId: 'local',
  workspacePath: process.cwd(),
  run: { runId: '00000000-0000-4000-8000-000000000001' },
  retiredRuns: [],
  hookBindingId: 'acp-synthetic-binding',
  hookToken: 'acp-synthetic-token',
  createdAt: Date.now(),
  updatedAt: Date.now(),
  nativeHandle: { kind: 'acp', adapterId: 'packed-acp', sessionId: 'packed-native' }
}
await acpStore.compareAndSwap(null, acpSession)
packedControlClient = await connectLocalAgentMux()
const resolvedAcp = JSON.parse((await cli([
  'agent', 'inspect', '--acp-native', 'packed-native', '--adapter', 'packed-acp'
])).stdout)
assert.equal(resolvedAcp.result.session.agentSessionId, acpSession.agentSessionId)
await controlServer.stop()
await packedControlClient.dispose()
await rm(capabilityRoot, { recursive: true, force: true })
const earlyCloseRoot = await mkdtemp(fixturePath("tmp/agentmux-packed-control-close-"))
const earlyClosePath = join(earlyCloseRoot, 'control.sock')
const earlyCloseSockets = new Set()
const earlyCloseServer = createServer((socket) => {
  earlyCloseSockets.add(socket)
  socket.once('close', () => earlyCloseSockets.delete(socket))
  socket.end('{"jsonrpc":')
})
await new Promise((resolve, reject) => {
  earlyCloseServer.once('error', reject)
  earlyCloseServer.listen(earlyClosePath, resolve)
})
const earlyCloseClient = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: earlyClosePath } })
try {
  await assert.rejects(earlyCloseClient.call('app.inspect', {}), error => error?.code === 'CONTROL_PROTOCOL_ERROR')
} finally { await earlyCloseClient.dispose() }
await new Promise((resolve) => {
  earlyCloseServer.close(resolve)
  for (const socket of earlyCloseSockets) socket.destroy()
})
await rm(earlyCloseRoot, { recursive: true, force: true })
const missingStopClient = await connectLocalAgentMux()
await missingStopClient.stopAgent(acpSession.agentSessionId, acpSession.run)
assert.equal((await missingStopClient.ensureAgentContinuity({
  agentSessionId: acpSession.agentSessionId,
  expectedRun: acpSession.run,
  operationId: 'packed-missing-run-retirement'
})).kind, 'retired')
assert.equal((await missingStopClient.ensureAgentContinuity({
  agentSessionId: 'another-agent-session',
  expectedRun: acpSession.run,
  operationId: 'packed-cross-session-retirement'
})).kind, 'unavailable')
await missingStopClient.dispose()

const crashWorker = spawnOwned(process.execPath, [lifecycleCrashFixture], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AGENTMUX_FAKE_CODEX: fakeCodex }
})
const crashCheckpoint = await firstJsonLine(crashWorker, 'lifecycle crash worker')
assert.equal(crashCheckpoint.type, 'run-started-before-commit')
const beforeCrashRecovery = await connectLocalAgentMux()
const uncommittedRun = (await beforeCrashRecovery.listRuns()).find(
  (run) => run.runId === crashCheckpoint.runId
)
assert.equal(uncommittedRun?.state, 'running')
assert.ok(uncommittedRun?.pid)
await beforeCrashRecovery.dispose()
crashWorker.kill('SIGKILL')
await once(crashWorker, 'exit')
const afterCrashRecovery = await connectLocalAgentMux()
// A lost Session commit must preserve the already started Run. Only an explicit
// retirement below may remove its binding and reap the original process.
const crashRun = { runId: crashCheckpoint.runId }
const originalCreation = afterCrashRecovery.resolveAgentSession({ kind: 'run', run: crashRun })
assert.equal(originalCreation.agentSessionId, 'crash-semantic')
assert.equal(originalCreation.creation.createOperationId, 'crash-after-run-start')
assert.deepEqual(originalCreation.creation.createdRun, crashRun)
assert.deepEqual(afterCrashRecovery.agentSessions().map(session => session.run), [crashRun])
const recoveredRun = (await afterCrashRecovery.statusAgent(originalCreation.agentSessionId)).run
assert.equal(recoveredRun.state, 'running')
assert.equal(recoveredRun.pid, uncommittedRun.pid)
assert.deepEqual(originalCreation.terminalHandshake.run, crashRun)
assert.equal(originalCreation.terminalHandshake.acknowledged, true)
assert.deepEqual(originalCreation.terminalHandshake.inputByteRange, { startByte: 0, endByte: 5 })
assert.equal(recoveredRun.acceptedInputBytes, originalCreation.terminalHandshake.inputByteRange.endByte)
assert.equal(await processIsGone(uncommittedRun.pid), false)
await afterCrashRecovery.stopAgent(originalCreation.agentSessionId, crashRun)
assert.deepEqual(afterCrashRecovery.agentSessions(), [])
assert.equal((await afterCrashRecovery.listRuns()).some(
  (run) => run.runId === crashCheckpoint.runId
), false)
assert.equal(await processIsGone(uncommittedRun.pid), true)
assert.throws(
  () => afterCrashRecovery.resolveAgentSession({ kind: 'run', run: { runId: crashCheckpoint.runId } }),
  (error) => error?.code === 'STALE_AGENT_SESSION_BINDING'
)
await afterCrashRecovery.dispose()

// Actual installed SSH business consumption is qualified by the joined Farm proof.

const cleanupSentinel = await third.createTerminal({
  workspacePath: process.cwd(),
  command: process.execPath,
  args: ['-e', 'setInterval(() => {}, 1_000)']
})
assert.ok(cleanupSentinel.pid)
await third.dispose()

process.stdout.write(`${JSON.stringify({
  runId: run.runId,
  pid: originalPid,
  replayStartByte: suffix.replay[0]?.startByte,
  sharedReplayWhileAttached: true,
  agentSharedReplayWhileAttached: true,
  freshViewReplayIndependentOfDurableSession: true,
  resize: '101x37',
  interruptStillLive: true,
  dedupOccurrences,
  stubbornPids,
  codexSemanticSession: codex.agentSessionId,
  codexNativeSession: 'native-codex-semantic-1',
  semanticContinuity: 'conflict-resumed-retired',
  terminalHandshake: 'query-ack-prompt',
  stopEpochReadiness: [
    'missing-stop-rejected-before-payload',
    'tail-lookbehind-ready',
    'post-cursor-live-ready',
    'concurrent-single-consumer',
    'crash-recovered-once'
  ],
  promptCrashRecovery: true,
  interactionCrashRecovery: true,
  cliResolveKinds: ['agent-session', 'provider-native', 'acp-native', 'run'],
  cliControl: true,
  naturalTerminalStop: true,
  crashRecovery: true,
  cleanupSentinelPid: cleanupSentinel.pid,
  remote: 'unsupported'
})}\n`)
