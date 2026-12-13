import { fileURLToPath } from 'node:url'
import { appendFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { defineConfig } from 'vitest/config'
import { relative, resolve } from 'node:path'

const coreSourceRoot = new URL('../../../packages/core/', import.meta.url)
const coreSourceAliases = Object.entries(JSON.parse(readFileSync(new URL('package.json', coreSourceRoot), 'utf8')).exports as Record<string, { import: string }>)
  .filter(([key]) => key !== '.')
  .map(([key, entry]) => ({
    find: '@agentmux/core/' + key.slice(2),
    replacement: fileURLToPath(new URL(entry.import.replace('./dist/', './src/').replace(/\.js$/u, '.ts'), coreSourceRoot))
  })).sort((a, b) => b.find.length - a.find.length)

const root = resolve(import.meta.dirname, '../../..'), mutation = process.env.CONNECTION_API_HOST_MUTANT
const mutations = {
  'require-live-pause': { path: 'packages/connectors/src/connection-services.ts', before: '(await policyServices()).bindings!.pause', after: '(await ensure()).connections.bindings!.pause' },
  'require-live-revoke': { path: 'packages/connectors/src/connection-services.ts', before: '(await policyServices()).bindings!.grant', after: '(await ensure()).connections.bindings!.grant' },
  'mix-alias-results': { path: 'packages/connectors/src/publication-host.ts', before: "if (config?.adapterId === adapterId) this.wake(lane)\n      } catch { lane.observation", after: "if (config?.adapterId === adapterId) this.wake(lane)\n      } catch (error) { throw error; lane.observation" },
  'drop-independent-bindings': { path: 'packages/connectors/src/publication-host.ts', before: 'partial = !!page?.bindingsUnconfirmed', after: 'if (page?.bindingsUnconfirmed) return' },
  'copy-grant-on-filter': { path: 'packages/connectors/src/room-binding.ts', before: 'this.writeBinding(binding)\n        if (!original)', after: 'this.writeBinding(binding)\n        if (original) this.carryGrants(current, binding)\n        if (!original)' },
  'ignore-main-role': { path: 'packages/connectors/src/mote-chat.ts', before: 'spaceId, source.roleRevision, current.hostId', after: 'spaceId, current.hostId' },
  'trust-inbound': { path: 'packages/connectors/src/mote-chat.ts', before: 'input.confirmMainBot && (actual?.revision ?? 0) + 1', after: '(actual?.revision ?? 0) + 1' },
  'skip-final-role-read': { path: 'packages/connectors/src/connection-api.ts', before: 'const current = read(), config =', after: 'const current = identity, config =' },
  'require-publication': { path: 'packages/connectors/src/connection-services.ts', before: 'await directoryServices(), result = await owner.connections.applicationAccess.configure', after: 'await ensure(), result = await owner.connections.applicationAccess.configure' },
  'require-executor': { path: 'packages/connectors/src/mote-chat.ts', before: 'if (opening) await this.options.assertReady', after: 'if (input.values.enabled || moteChatGroupsEnabled(input.values)) await this.options.assertReady' },
  'freeze-private-settings': { path: 'packages/connectors/src/mote-chat.ts', before: '(original.groupRouteRevision ?? original.revision)', after: 'original.revision' },
  'grant-while-paused': { path: 'packages/connectors/src/room-binding.ts', before: "!canChangeRoomAccess(binding, current, input.state === 'revoked' ? 'revoke' : input.capabilities)", after: "binding.state === 'detached'" },
  'block-reduction': { path: 'packages/connectors/src/room-binding.ts', before: "!canChangeRoomAccess(binding, current, input.state === 'revoked' ? 'revoke' : input.capabilities)", after: "binding.state !== 'active' && input.state !== 'revoked'" },
  'isolate-config': { path: 'packages/connectors/src/connection-api.ts', before: "if (identity && identity.agentSessionId === input.agentSessionId)", after: "if (!result.bindingsUnconfirmed && identity && identity.agentSessionId === input.agentSessionId)" },
  'require-defaults': { path: 'packages/connectors/src/room-binding.ts', before: "catch { return { members, issue: 'application-unconfirmed' as const } }", after: "catch (error) { throw error }" },
  'require-live-ingress': { path: 'packages/connectors/src/connection-services.ts', before: '(await readIngress()).list(input)', after: '(await ensure()).ingress!.list(input)' },
  'require-live-publication': { path: 'packages/connectors/src/connection-services.ts', before: 'inspectDelivery(receiptsFor(directory), input)', after: '(await ensure()).publication!.inspect(input)' },
  'image-message-scope': { path: 'packages/connectors/src/adapters/feishu/image-resource.ts', before: 'message.chat_id !== conversationId || ', after: '' },
  'wrong-bot': { path: 'packages/connectors/src/connection-api.ts', before: 'await adapter.authenticate?.(originalConfig, credential)', after: 'void originalConfig' },
  'foreign-binding': { path: 'packages/connectors/src/connection-api.ts', before: "return context.actor.kind !== 'agent' || context.session?.agentSessionId === binding.agentSessionId && context.session.hostId === binding.executionHostId", after: 'return true' },
  'credential-output': { path: 'packages/connectors/src/connection-api.ts', before: 'const safe = redaction.sanitize(checked.response.body as unknown as ConnectionApiJson)', after: 'const safe = { value: checked.response.body, redacted: false }' }
}
if (mutation && !Object.hasOwn(mutations, mutation)) throw Error('Unknown native API Host mutation')
export default defineConfig({ root, cacheDir: resolve(root, '.cache/connection-api'), resolve: { alias: [
  { find: /^@agentmux\/core$/, replacement: resolve(root, 'packages/core/src/index.ts') },
  ...coreSourceAliases
] }, plugins: [{ name: 'original-native-api-owners', enforce: 'pre', transform(source, id) {
  const path = relative(root, id.split('?')[0]!)
  if (!/^packages\/connectors\/(?:src|test)\//u.test(path) && !/^packages\/core\/src\/(?:public-rpc|connection-api|connections|room-binding)/u.test(path)) return
  let loaded = source
  const selected = mutation ? mutations[mutation as keyof typeof mutations] : undefined
  if (selected?.path === path) {
    if (source.split(selected.before).length !== 2) throw Error('Native API mutation needs the exact original owner anchor')
    loaded = source.replace(selected.before, selected.after)
  }
  if (process.env.CONNECTION_API_HOST_LOADED) {
    const sha = (v: string) => createHash('sha256').update(v).digest('hex')
    const row = { path, originalSHA256: sha(source), loadedSHA256: sha(loaded), mutation: selected?.path === path ? mutation : null }
    loaded = `import {appendFileSync as __nativeApiLoaded} from 'node:fs'; __nativeApiLoaded(${JSON.stringify(process.env.CONNECTION_API_HOST_LOADED)},${JSON.stringify(JSON.stringify(row) + '\n')});\n` + loaded
  }
  return { code: loaded, map: null }
} }], test: { passWithNoTests: false, fileParallelism: false, include: ['packages/connectors/test/room-binding-public-consumer.test.ts', 'packages/connectors/test/room-binding.test.ts', 'packages/connectors/test/human-accounts.test.ts', 'packages/connectors/test/connection-services-owner.test.ts', 'packages/connectors/test/mote-chat-owner.test.ts', 'packages/connectors/test/connection-api-host.test.ts', 'packages/connectors/test/connection-api-consumer.test.ts'], setupFiles: [resolve(root, 'vitest.setup.ts')], maxWorkers: 1, testTimeout: 25_000 } })
