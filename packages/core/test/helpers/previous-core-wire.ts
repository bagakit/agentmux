import { build } from 'esbuild'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AgentMuxClient } from '../../src/client.js'
import type { AgentMuxFileAgentSessionStore } from '../../src/agent-session-store.js'

/** Two real Core owners with different wire/guidance producers, without a stale dist.
 * Only the earlier formatter and optional resume context producer change. Its
 * journal, author checks, claim recipe and transport use this candidate's source.
 */
export async function previousWireCore(options: { resumeWithoutGuidance?: boolean } = {}): Promise<{
  owner: { AgentMuxClient: typeof AgentMuxClient; AgentMuxFileAgentSessionStore: typeof AgentMuxFileAgentSessionStore }
  close(): Promise<void>
}> {
  const root = await mkdtemp(join(tmpdir(), 'amux-previous-wire-'))
  const packageRoot = resolve(import.meta.dirname, '../..')
  const sourceRoot = join(packageRoot, 'src')
  const producers = new Map([
    [join(sourceRoot, 'agent-message-render.ts'), `
export function renderAgentMuxMessageEnvelope(envelope) {
  const source = envelope.sender.kind === 'agent-session' && envelope.senderSessionId !== null
    ? 'Agent ' + envelope.senderSessionId
    : envelope.sender.kind === 'external'
      ? 'External ' + [envelope.sender.actor.application.domain, envelope.sender.actor.application.appId, envelope.sender.actor.idType, envelope.sender.actor.userId, envelope.sender.externalConversationId].map(encodeURIComponent).join('/')
      : 'unverified local process'
  return '[Message from ' + source + ']\\n' + envelope.body
}`],
    [join(sourceRoot, 'amux-protocol.ts'), `
export function renderAmuxProtocol(id, template, values) {
  if (id === 'context' && template === 'wire') return '<amux from="amux">\\n' + values.content + '\\n</amux>'
  return original.renderAmuxProtocol(id, template, values)
}`]
  ])
  if (options.resumeWithoutGuidance) producers.set(join(sourceRoot, 'agent-outbound-message.ts'), `
export function composeAgentResumePrompt(prompt, note, inputContext) {
  return original.composeAgentPrompt(prompt, note, inputContext)
}`)
  try {
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await symlink(join(packageRoot, 'node_modules'), join(root, 'node_modules'), 'dir')
    await build({
      stdin: { contents: "export { AgentMuxClient } from './src/client.js'; export { AgentMuxFileAgentSessionStore } from './src/agent-session-store.js'", resolveDir: packageRoot, sourcefile: 'previous-core-entry.ts', loader: 'ts' },
      outfile: join(root, 'core.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node24', packages: 'external', logLevel: 'silent',
      plugins: [{ name: 'previous-wire-producer-only', setup(builder) {
        builder.onResolve({ filter: /[/\\](agent-message-render|amux-protocol|agent-outbound-message)\.js$/ }, args => {
          const path = resolve(args.resolveDir, args.path.replace(/\.js$/, '.ts'))
          if (producers.has(path)) return { path, namespace: 'previous-wire' }
        })
        builder.onLoad({ filter: /.*/, namespace: 'previous-wire' }, ({ path }) => ({
          contents: `import * as original from ${JSON.stringify(path)}\nexport * from ${JSON.stringify(path)}\n${producers.get(path)}`,
          resolveDir: sourceRoot
        }))
      } }]
    })
    return { owner: await import(pathToFileURL(join(root, 'core.mjs')).href), close: async () => { await rm(root, { recursive: true, force: true }) } }
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}
