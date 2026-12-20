// Private in-process Files port for a synthetic home. No running Host, network or live configuration.
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { register } from 'node:module'
import { fileURLToPath } from 'node:url'

register(new URL('../agent-promotion/source-loader.mjs', import.meta.url))
const { FileReadOwner } = await import('../../../../host/src/file-read-owner.ts')
const { FilePathMutations } = await import('../../../../host/src/file-path-mutations.ts')
const { OrdinaryWorkspaceFiles } = await import('../../../../host/src/ordinary-files.ts')
const { memoryIndexForLaunch } = await import('../../../../../packages/core/src/knowledge-memory.ts')
const { isKnowledgeCliMethod, runKnowledgeCli } = await import('../../../../../packages/core/src/agentmux-cli-knowledge.ts')
const { parseAgentMuxCliInvocation } = await import('../../../../../packages/core/src/agentmux-cli-commands.ts')

export function fixtureOwner(path) {
  const workspace = { id: 'fixture', hostId: 'local', kind: 'folder', path }
  const zone = { zoneId: 'original', workspaceId: workspace.id, hostId: 'local', directoryPath: path, kind: 'directory' }
  const files = new OrdinaryWorkspaceFiles()
  const paths = new FilePathMutations({ directory: path, files, noteLease: work => work() })
  return new FileReadOwner({ catalog: async () => ({ zones: [zone], bindings: [] }),
    workspace: id => id === workspace.id ? workspace : undefined, files, paths })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cwd, dir, access, ...args] = process.argv.slice(2)
  if (args.includes('--help') || args.includes('--skill') || (args[0] === 'knowledge' && args[1] === 'playbook')) {
    process.argv.splice(2, 3)
    await import('../../../../../packages/core/src/agentmux.ts')
  } else await delegate(cwd, dir, access, args)
}

async function delegate(cwd, dir, access, args) {
  const owner = fixtureOwner(cwd)
  const log = text => appendFile(join(dir, 'calls'), text + '\n')
  const client = { async call(method, p) {
    if (method === 'file.stat') {
      await log('stat ' + p.path)
      return owner.stat(p)
    }
    if (method === 'file.read') {
      await log('read ' + p.path)
      return owner.read(p)
    }
    await log('attempt ' + p.path)
    if (access !== 'write' || method !== 'file.write' || !['MEMORY.md','refs/dispatch.md'].includes(p.path)) throw Error('Outside exercise authority')
    const receipt = await owner.write(p)
    await log(receipt.result.status + ' ' + p.path + (p.path === 'MEMORY.md' ? ' ' + memoryIndexForLaunch(p.content).split('\n')[0] : ''))
    return receipt
  } }
  const { command: { method }, params } = await parseAgentMuxCliInvocation(args)
  if (method === 'file.read' || method === 'file.stat') {
    console.log(JSON.stringify({ ok: true, operation: method, result: await client.call(method, params) }))
    return
  }
  if (!isKnowledgeCliMethod(method) || (method === 'knowledge.correct' && params.mode !== 'check')) throw Error('Outside exercise authority')
  const reply = await runKnowledgeCli(client, method, params)
  if (method === 'knowledge.dream') {
    await log('review ' + reply.result.status + ' ' + reply.result.observation.scopeRef)
    if (params.unregistered && reply.result.status === 'candidate') {
      const { path, before, after } = params.unregistered.entry
      await log('preview ' + JSON.stringify({ path, before, after }))
    }
  }
  console.log(JSON.stringify(reply))
  if (!reply.ok) process.exitCode = 1
}
