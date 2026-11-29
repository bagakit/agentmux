import { defineConfig } from 'vitest/config'
import { relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const mutations = {
  owner: ['connection-host.js', "actor.kind === 'agent' && this.adapters.get(adapterId)?.hostIdentity", 'false'],
  oauth: ['adapters/feishu/index.js', "credential, 'oauth',", "credential, 'ws',"],
  socket: ['adapters/feishu/index.js', "credential, 'ws',", "credential, 'oauth',"],
  fallback: ['adapters/feishu/assertion.js', 'if (!source)', 'if (!source) return { params: { appSecret: credential } }; if (!source)'],
  discovery: ['platform-adapters.js', 'createFeishuConnectionAdapter(), discordAdapter', "createFeishuConnectionAdapter({ format: 'unregistered' }), discordAdapter"],
  application: ['adapters/feishu/assertion.js', 'descriptor.appId !== application.appId', 'false'],
  redact: ['adapters/feishu/index.js', 'api?.protect(assertion)', 'void assertion']
} as const
const variant = process.env.FEISHU_ASSERTION_MUTANT, change = mutations[variant as keyof typeof mutations]
if (variant && !change) throw Error('Unknown assertion mutation')
export default defineConfig({ root, plugins: [{ name: 'feishu-assertion-built', enforce: 'pre',
  transform(code, id) {
    if (!change || relative(resolve(root, 'packages/connectors/dist'), id) !== change[0]) return
    if (code.split(change[1]).length !== 2) throw Error('Mutation requires a unique compiled owner')
    return 'console.error("FEISHU_ASSERTION_MUTANT_LOADED ' + variant + '");\n' + code.replace(change[1], change[2])
  }
}], test: { server: { deps: { external: [/\/packages\/core\/dist\//] } }, include: ['packages/connectors/test/feishu-assertion.test.ts'], environment: 'node', fileParallelism: false, passWithNoTests: false, globalSetup: [], testTimeout: 45_000 } })
