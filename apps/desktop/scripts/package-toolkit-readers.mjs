import { isDeepStrictEqual } from 'node:util'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { AgentMuxControlServer, agentMuxControlTimeoutMs } from '@agentmux/core'
import { AGENT_OBSERVATION_TOOL_ID as toolId, OUTPUT_WINDOW_MS, outputThroughput } from '@agentmux/core/output-throughput'

const moduleUrl = (app, name) => pathToFileURL(join(app, 'Contents/Resources/app/node_modules/@agentmux/core/dist', name))

// This describes only the outgoing bundle's decoder, never a remote or already running process.
async function outgoingReader(app, original) {
  if (!app) return 'absent'
  try {
    const { parseToolkitSnapshot } = await import(moduleUrl(app, 'toolkit.js'))
    parseToolkitSnapshot(original)
    return 'accepts-default'
  } catch (error) {
    return error?.code === 'CONTROL_PROTOCOL_ERROR' ? 'requires-upgrade' : 'unknown'
  }
}

async function readWindow(rpc, expected, shape) {
  const { snapshot } = await rpc.call('toolkit.inspect', { toolId }, {
    signal: AbortSignal.timeout(agentMuxControlTimeoutMs('toolkit.get'))
  })
  if (!isDeepStrictEqual(snapshot, expected)) throw new Error(`toolkit.inspect lost ${shape} coverage.`)
  const first = Promise.withResolvers()
  const lease = await rpc.subscribe('toolkit.watch', { toolId }, {
    signal: AbortSignal.timeout(agentMuxControlTimeoutMs('toolkit.watch')),
    onInitial() {},
    onEvent: event => first.resolve(event.data),
    onEnd: error => first.reject(error ?? new Error('Toolkit watch ended before its first snapshot.'))
  })
  try {
    if (!isDeepStrictEqual(await first.promise, expected)) throw new Error(`toolkit.watch lost ${shape} coverage.`)
  } finally { await lease.dispose() }
}

// The packaged CLI and forwarding Host use this same external Core client. Exercise it
// against a private Core owner, without sampling user data or contacting a serving Host.
export async function prepareToolkitReaders(currentApp, candidateApp) {
  const client = moduleUrl(candidateApp, 'public-rpc-client.js')
  const staged = await stat(client, { bigint: true })
  const { connectAgentMuxRpc } = await import(client)
  const at = OUTPUT_WINDOW_MS * 2
  const observation = outputThroughput([{ source: 'probe', at, outputTokens: 3, inputTokens: 2 }], at, 1, [], false)
  const full = { schema: 'agentmux.toolkit.v1', kind: 'throughput', toolId, observation }
  const original = { ...full, observation: { ...observation, samples: observation.samples.map(({ at, outputTokens }) => ({ at, outputTokens })) } }
  const directory = await mkdtemp(join(tmpdir(), 'amux-read-'))
  const socketPath = join(directory, 'rpc')
  let sample = original
  let server
  try {
    server = new AgentMuxControlServer({ socketPath, coreClients: () => [], toolkit: {
      execute: async () => ({ operation: 'toolkit.get', snapshot: sample }),
      subscribe: async (_id, publish) => { publish(sample); return { dispose() {} } }
    } })
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    try {
      await readWindow(rpc, original, 'original')
      sample = full
      await readWindow(rpc, full, 'negotiated')
    } finally { await rpc.dispose() }
  } finally {
    try { await server?.stop() } finally { await rm(directory, { recursive: true, force: true }) }
  }
  const outgoing = await outgoingReader(currentApp, original)
  return {
    report: { outgoing, candidate: 'ready', externalReaders: 'unverified' },
    async confirmInstalled(app) {
      // The signed stage is renamed in place. Check the reader itself before launch.
      const installed = await stat(moduleUrl(app, 'public-rpc-client.js'), { bigint: true })
      if (installed.dev !== staged.dev || installed.ino !== staged.ino || installed.mtimeNs !== staged.mtimeNs)
        throw new Error('The installed Core reader differs from the preflighted candidate.')
    }
  }
}
