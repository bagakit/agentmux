import { readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentInputImageReference } from '../src/agent-input-resource.js'
import { promptMessageId } from '../src/agent-message-identity.js'
import { parseAgentMuxMessageFrame } from '../src/agent-message-render.js'
import { sessionSemanticResumeSourceRuns } from '../src/agent-session-resume-sources.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { fileUploadRevision, type AgentMuxRpcFileUploadsOwner, type FileUploadIdentity } from '../src/public-rpc-files.js'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import type { AgentMuxRunRef } from '../src/types.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'

const entry = (path: string) => resolve(import.meta.dirname, path)
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
type Request = { pid: number; method: string; id: string; params: { sessionId: string; prompt: { text: string }[] } }

it('rejoins a draft image after semantic Run replacement and a separate Host process restart', async ({ onTestFinished }) => {
  // Exercise the actual clients at runtime without compiling their trees into Core.
  const composer: {
    encodeSelectedImageReference(text: string, upload: FileUploadIdentity): string
    expandComposerInput(draft: string): { text: string; inputImages: AgentInputImageReference[] }
  } = await import(/* @vite-ignore */ entry('../../client-ui/src/lib/composer-semantic-reference.ts'))
  const scope = await headlessFixture({ ownerEntry: entry('fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('fixtures/acp-spatial-host-loader.mjs')] })
  onTestFinished(scope.cleanup)
  const connect = async () => {
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
    onTestFinished(() => rpc.dispose())
    return rpc
  }
  let rpc = await connect(), core = await scope.client(rpc)
  let current: { agentSessionId: string; run: AgentMuxRunRef } | undefined
  try {
    const trace = join(scope.root, 'requests.ndjson'), release = join(scope.root, 'ready')
    const calls = async (): Promise<Request[]> => (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const prompts = async () => (await calls()).filter(call => call.method === 'session/prompt')
    await writeFile(release, 'ready')
    const executorId = 'private-image-agent'
    const nativeSessionId = '829bc99d-fcb4-4ce3-8c7c-679b38b9c207'
    await core.configureHostExecutor({ executorId, config: {
      providerId: 'antigravity', label: 'Private ACP image fixture', command: entry('fixtures/acp-run-cli.mjs'),
      args: [], env: { ACP_RUN_TRACE: trace, ACP_RUN_RELEASE: release, ACP_RUN_RESUME_RELEASE: release,
        ACP_RUN_IMAGES: 'enabled', ACP_RUN_NATIVE_HISTORY_ID: nativeSessionId }, injectAgentMuxGuide: false
    } })
    const spatial = new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json'))
    const { spaceId, zoneId } = (await spatial.read())!.graph.bindings[0]!
    const { agent } = await rpc.call('agent.open', { operationId: 'open-image-conversation', focus: false,
      destination: { spaceId, zoneId, newTab: true },
      content: { kind: 'new-agent', executorId, launchOptions: { interaction: 'acp' } } })
    if (!agent?.runId) throw new Error('No private image Session was opened.')
    const { agentSessionId, runId } = agent
    current = { agentSessionId, run: { runId } }
    const before = await until(() => core.readAgentSession(agentSessionId), session =>
      session?.nativeHandle?.sessionId === nativeSessionId, 'the original provider session')
    const bytes = Buffer.from(png, 'base64')
    const upload = { hostId: 'local', agentSessionId, expectedRun: current.run, operationId: 'draft-upload',
      name: 'image.png', mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) }
    const file = await rpc.call('file.upload', { ...upload, dataBase64: png })
    if (file.status !== 'uploaded') throw Error('Private upload failed: ' + file.status)
    const uploadDirectory = dirname(dirname(file.path))
    expect(uploadDirectory.startsWith(await realpath(scope.root) + sep)).toBe(true)
    const draft = 'Read the original ' + composer.encodeSelectedImageReference('@' + file.path, upload)

    const resumed = await core.restartAgent({ agentSessionId, expectedRun: current.run, operationId: 'resume-image-conversation' })
    current = resumed
    expect(resumed.run.runId).not.toBe(runId)
    expect(resumed).toMatchObject({ agentSessionId, nativeHandle: before!.nativeHandle })
    const resume = (await calls()).find(call => call.method === 'session/resume')!
    expect(resume.params.sessionId).toBe(nativeSessionId)
    expect(resume.pid).not.toBe((await calls())[0]!.pid)

    // A transient resource failure must leave the durable input before the dispatch gate.
    const offline = file.path + '.offline'
    await rename(file.path, offline)
    const { text, inputImages } = composer.expandComposerInput(draft)
    expect(inputImages).toMatchObject([{ upload }])
    const input = { agentSessionId, expectedRun: resumed.run, operationId: 'submit-draft', prompt: text, inputImages,
      execution: 'immediate' as const, admissionIntent: { kind: 'session-conversation' as const } }
    const { key } = await rpc.call('agent.input.submit', input)
    expect(key).toEqual({ kind: 'prompt', agentSessionId, expectedRun: resumed.run, submissionId: input.operationId })
    const messageId = promptMessageId(key)
    const read = () => core.inspectAgentInput({ key })
    const waiting = await until(read, value => value?.observation === 'rejoin-needed', 'manual retry of the original image')
    expect(waiting).toMatchObject({ key, status: 'waiting', persistence: 'confirmed', admission: null,
      control: { waiting: { failure: { code: 'AGENT_PROMPT_IMAGE_UNAVAILABLE',
        controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } } } } })
    expect(await prompts()).toEqual([])

    const owner = scope.owner, pid = scope.ownerProcess.pid
    await rpc.dispose()
    await core.dispose()
    await scope.restart()
    rpc = await connect()
    core = await scope.client(rpc)
    expect(scope.ownerProcess.pid).not.toBe(pid)
    expect(scope.owner).toMatchObject({ runtimeId: owner.runtimeId, ctxmux: owner.ctxmux })
    expect(scope.owner.ownerInstanceId).not.toBe(owner.ownerInstanceId)
    const recovered = await core.readAgentSession(agentSessionId)
    expect(recovered).toMatchObject({ run: resumed.run, nativeHandle: before!.nativeHandle })
    expect(sessionSemanticResumeSourceRuns(recovered!)).toEqual([resumed.run.runId, runId])
    const restored = await read()
    expect(restored).toMatchObject({ ref: waiting!.ref, status: 'waiting', admission: null })
    expect(await prompts()).toEqual([])
    await rename(offline, file.path)
    expect(await rpc.call('file.upload.inspect', upload)).toEqual(file)
    // The Host may still be finishing an automatic observation. A user click
    // in that window must wake the same input without requiring a preview first.
    const retry = () => rpc.call('agent.input.rejoin', { ref: waiting!.ref, scope: 'wake-only' })
    const retries = await Promise.all([retry(), retry()])
    expect(await rpc.call('agent.input.resource', { key, index: 0, revision: upload.revision, maxBytes: bytes.length }))
      .toMatchObject({ status: 'available', dataBase64: png })
    const delivered = await until(read, value => value?.status === 'admitted', 'the resumed writer admitted the original image')
      .catch(async error => {
        const receipt = await read()
        const outstanding = receipt?.control.waiting
        throw new Error(JSON.stringify({ restored: restored?.observation, retries: retries.map(r => r.observation),
          latest: receipt?.observation, reason: outstanding?.reason, prompts: (await prompts()).length }), { cause: error })
      })
    await retry()
    const sent = await prompts()
    // Restoring the file can race the cold observer between the inline byte
    // read and the Host reference check. The exact claim freezes which won.
    const reference = delivered!.admission?.admission?.intent?.imageDelivery === 'file-references'
    const inline = [{ type: 'text' }, { type: 'image', mimeType: 'image/png', data: png }]
    expect(sent).toMatchObject([{ pid: resume.pid, params: { sessionId: nativeSessionId,
      prompt: reference ? [{ type: 'text' }] : inline } }])
    expect(parseAgentMuxMessageFrame(sent[0]!.params.prompt[0]!.text)).toMatchObject({
      declaredHumanMessageId: messageId,
      body: reference ? 'Read the original [Image 1: ' + JSON.stringify(file.path) + ']' : 'Read the original [Image 1]'
    })
    expect(delivered).toMatchObject({ key, admission: { admission: { native: { requestId: sent[0]!.id },
      intent: { messageId, message: { inputImages: [{ upload }] } } } } })
    expect((await core.readAgentInputMailbox({ agentSessionId })).items).toMatchObject([
      { kind: 'item', item: { kind: 'controlled', intent: { key, source: { kind: 'prompt', prompt: text, inputImages } } } }
    ])

    // A retained upload for this Session with genuine bytes but no continuity receipt
    // must stay unavailable even when the user explicitly rejoins it.
    const unrelated = { ...upload, operationId: 'unrelated-upload', expectedRun: { runId: 'unrelated-run' } }
    const { FileUploadOwner }: { FileUploadOwner: new (directory: string) => AgentMuxRpcFileUploadsOwner } =
      await import(/* @vite-ignore */ entry('../../../apps/host/src/file-upload-owner.ts'))
    const ownerFiles = new FileUploadOwner(uploadDirectory)
    const foreign = await ownerFiles.upload({ ...unrelated, dataBase64: png })
    if (foreign.status !== 'uploaded') throw Error('Cannot seed unrelated upload')
    expect(await rpc.call('file.upload.inspect', unrelated)).toEqual(foreign)
    const other = composer.expandComposerInput('Read the original ' + composer.encodeSelectedImageReference('@' + foreign.path, unrelated))
    const wrong = await rpc.call('agent.input.submit', { ...input, operationId: 'unrelated-draft', prompt: other.text, inputImages: other.inputImages })
    const blocked = async () => {
      const receipt = await until(() => core.inspectAgentInput({ key: wrong.key }),
        item => !!item && item.observation !== 'owned', 'unrelated Run held before dispatch')
      expect(receipt).toMatchObject({ status: 'waiting', observation: 'rejoin-needed', admission: null,
        control: { waiting: { failure: { code: 'AGENT_PROMPT_IMAGE_UNAVAILABLE' } } } })
      return receipt!.ref
    }
    await rpc.call('agent.input.rejoin', { ref: await blocked(), scope: 'wake-only' })
    await blocked()
    expect(await rpc.call('agent.input.resource', { key: wrong.key, index: 0, revision: unrelated.revision, maxBytes: bytes.length }))
      .toMatchObject({ status: 'unavailable' })
    expect(await prompts()).toEqual(sent)

    // A separate healthy input must still get the actual inline bytes, even
    // when the unrelated upload remains parked on the same recipient.
    const healthy = await rpc.call('agent.input.submit', { ...input, operationId: 'independent-after-rejoin' })
    await until(() => core.inspectAgentInput({ key: healthy.key }), item => item?.status === 'admitted', 'independent original image')
    const all = await prompts()
    expect(all).toHaveLength(2)
    expect(all[0]).toEqual(sent[0])
    expect(all[1]).toMatchObject({ pid: resume.pid, params: { sessionId: nativeSessionId, prompt: inline } })
    expect(parseAgentMuxMessageFrame(all[1]!.params.prompt[0]!.text)).toMatchObject({
      declaredHumanMessageId: promptMessageId(healthy.key), body: 'Read the original [Image 1]'
    })
  } finally {
    if (current) await core.stopAgent(current.agentSessionId, current.run, { operationId: 'stop-image-conversation' })
  }
}, 90_000)
