import { isAbsolute } from 'node:path'
import { prepareProcessEnvironmentFromLoginShell, loginShellEnvironmentWarning } from '@agentmux/core'
import { startAgentMuxHost, agentMuxHostStore } from './host.js'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configuredHostClients } from './configured-host-clients.js'
// A local-only measurement has one explicit durable Store. An older executable
// receives no inherited Store and therefore cannot silently start a mobile listener.
const localArgument = process.argv.indexOf('--local-store')
const originalStore = process.env.AGENTMUX_AGENT_SESSION_STORE
const storePath = localArgument < 0 ? originalStore : process.argv[localArgument + 1]
if (!storePath || !isAbsolute(storePath)) throw new Error('The Host requires the original absolute Agent Session Store path.')
const storeArgument = process.argv.indexOf('--store')
if (storeArgument !== -1 && process.argv[storeArgument + 1] !== storePath) throw new Error('The Host Store argument and original namespace do not agree.')
if (localArgument >= 0) {
  if (process.argv.lastIndexOf('--local-store') !== localArgument || storeArgument >= 0 ||
      (originalStore !== undefined && originalStore !== storePath)) throw new Error('The local Host requires one original Store.')
  process.env.AGENTMUX_AGENT_SESSION_STORE = storePath
}
const connectionDirectory = process.env.AGENTMUX_CONNECTOR_DIRECTORY
const moteConfigurationPath = process.env.AGENTMUX_MOTE_CONFIGURATION_PATH
const configurationPath = process.env.AGENTMUX_HOST_CONFIGURATION_PATH
const outboundRelayConfigurationPath = process.env.AGENTMUX_OUTBOUND_RELAY_CONFIGURATION_PATH
const relayGatewayConfigurationPath = process.env.AGENTMUX_RELAY_GATEWAY_CONFIGURATION_PATH
const mobileBuildDirectory = process.env.AGENTMUX_MOBILE_BUILD_DIRECTORY ?? join(dirname(fileURLToPath(import.meta.url)), '../../mobile/dist')
// The long-lived execution owner must load the user's shell environment itself;
// a Desktop launched from Finder may still be hydrating when it starts this Host.
// Runtime namespace and Agent identity belong to the original launch context, not shell setup.
let environmentReady = false
let environmentPreparation: Promise<void> | undefined
function prepareExecutionEnvironment(intent?: { refresh: true }): Promise<void> {
  // A separate diagnostic refresh cannot take a previously prepared launch environment away.
  if (environmentReady && !intent?.refresh) return Promise.resolve()
  if (environmentPreparation) return environmentPreparation
  const preparation = prepareProcessEnvironmentFromLoginShell().then(environment => {
    // Retain the last complete exports on a failed refresh. Initial incomplete preparation
    // remains retryable; explicit checks always ask the same owner for current exports.
    environmentReady ||= environment.ok ? environment.mode === 'interactive-login' : environment.reason === 'unsupported-platform'
    const warning = loginShellEnvironmentWarning(environment)
    if (warning) process.stderr.write(`${warning}\n`)
  })
  environmentPreparation = preparation
  const release = () => { if (environmentPreparation === preparation) environmentPreparation = undefined }
  void preparation.then(release, release)
  return preparation
}
void prepareExecutionEnvironment()
const configured = configuredHostClients(configurationPath)
let host: Awaited<ReturnType<typeof startAgentMuxHost>> | undefined
let stopping: Promise<void> | undefined
let startup!: Promise<Awaited<ReturnType<typeof startAgentMuxHost>>>
const shutdown = (): Promise<void> => stopping ??= (async () => {
  // A request can arrive after the endpoint opens but before startup returns.
  // Await that same startup, then close every Host resource exactly once.
  const original = host ?? await startup
  const errors: unknown[] = []
  for (const close of [() => original.dispose(), () => configured.close()]) try { await close() } catch (error) { errors.push(error) }
  if (errors.length) { console.error(new AggregateError(errors, 'Host shutdown has unconfirmed resource releases. Original Runs are retained.')); process.exit(1) }
  process.exit(0)
})()
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => {
  void shutdown().catch(error => { console.error(error); process.exit(1) })
})
startup = startAgentMuxHost({ prepareExecutionEnvironment, store: agentMuxHostStore(storePath), mobileBuildDirectory, shutdown,
  ...(localArgument >= 0 ? { mobilePort: false } : {}),
  ...(outboundRelayConfigurationPath === undefined ? {} : { outboundRelayConfigurationPath }),
  ...(relayGatewayConfigurationPath === undefined ? {} : { relayGateway: { configurationPath: relayGatewayConfigurationPath } }),
  hostConfiguration: hostId => configured.configuration(hostId),
  ...(configurationPath === undefined ? {} : { configurationPath, executionHosts: configured }),
  ...(connectionDirectory === undefined && moteConfigurationPath === undefined ? {} : { connections: { directory: connectionDirectory,
    ...(moteConfigurationPath === undefined ? {} : { moteConfigurationPath }) } }) }).catch(async error => {
      try { await configured.close() } catch (cleanup) { throw new AggregateError([error, cleanup], 'Host startup and configured consumer cleanup failed.') }
      throw error
    })
host = await startup
// Start remote observations after the local service is available.
if (configurationPath !== undefined) configured.start()
// RPC owns the process lifetime. Parent/consumer exits have no relationship to a Run lifetime.
const { owner } = await host.hosted.call('runtime.owner.identity', {})
process.stdout.write(JSON.stringify({ protocol: 'jsonrpc-2.0', pid: process.pid, owner,
  mobileAccess: host.mobileAccessState() }) + '\n')
