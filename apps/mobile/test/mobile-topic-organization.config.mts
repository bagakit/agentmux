import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from '../vitest.config'
import { workspaceSourceExport } from '../../../packages/core/test/helpers/workspace-source-export.mjs'

const root = resolve(import.meta.dirname, '..'), repository = resolve(root, '../..')
const variants = {
  'stale-management-copy': ['useContentCopyAction(draft, copyText)', 'useContentCopyAction(draft?.newId, copyText)'],
  'optimistic-management-record': ['}, undefined, false)\n  }\n  /** One exact Mote file', '}, undefined, true)\n  }\n  /** One exact Mote file'],
  'unretained-management': ["if (!valid() || retained !== 'saved')", "if (!valid() || retained === 'conflict')"],
  'late-management-owner': ['start.rpc(method, input, context, fence)', 'start.rpc(method, input, context)'],
  'source-unavailable': ["runtime.availability !== 'connected'", "runtime.availability === 'connected'"],
  'first-management-draft': ['const primary = savedSlots.find(slot => slot.key === scopeKey) ?? (savedSlots.length === 1 ? savedSlots[0] : undefined)', 'const primary = savedSlots[0]'],
  'foreign-management-action': ['const slot = localFor(scopeKey), current = slot.draft', 'const slot = [...slots.current.values()].find(entry => entry.draft) ?? localFor(scopeKey), current = slot.draft'],
  'forget-topic-source': ['if (source.rpc !== rpc)', 'if (false)'],
  'accept-partial-move': ['found.categorySpaceIds.length === 1 && found.categorySpaceIds[0] === destination.spaceId', 'found.categorySpaceIds.includes(destination.spaceId)'],
  'keep-first-action': ["    if (current && current.rpc === rpc && actionKey", "    if (current) { setScreen('editor'); return }\n    if (current && current.rpc === rpc && actionKey"],
  'move-targets-current-source': ['destinations.map(value => <option', 'categories.map(value => <option'],
  'allow-repeat-confirmed': ["phase: matched ? 'settled' : 'unknown',\n          checked: !matched && canContinue && { revision: current.revision, spatialRevision: found?.spatialRevision ?? current.spatialRevision },",
    "phase: 'unknown',\n          checked: (matched || canContinue) && { revision: current.revision, spatialRevision: found?.spatialRevision ?? current.spatialRevision },"],
  'hide-original-target': ['const target = original ? targetName(original) : null', 'const target = null'],
  'replace-unknown': ["if (current && (current.phase !== 'editing' || hasChanges(current)))", "if (current && current.phase === 'editing' && hasChanges(current))"],
  'restored-without-origin-check': ['    if (!valid()) throw unavailable()\n    const action = current.action',
    '    if (!valid()) throw unavailable()\n    return { port: start.rpc, valid }\n    const action = current.action'],
} as const
const mutant = process.env.MOBILE_TOPIC_ORGANIZATION_MUTANT as keyof typeof variants | undefined
const evidence = process.env.MOBILE_TOPIC_ORGANIZATION_LOADED
if (mutant && !variants[mutant]) throw Error('Unknown organization mutation')
const source = 'src/topics/MobileTopicOrganization.tsx'
const topicSource = 'src/topics/topics-source.ts'
const hostOwner = '../host/src/topic-knowledge.ts'
const deviceOwner = 'src/recovery/device-workface.ts'
const mutationSource = mutant === 'optimistic-management-record' ? deviceOwner
  : mutant === 'source-unavailable' ? topicSource : source
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
export default defineConfig({ ...base, root, server: { fs: { allow: [repository, dirname(realpathSync(resolve(repository, 'node_modules')))] } },
  plugins: [...base.plugins ?? [], { name: 'mobile-topic-organization-loaded-source', enforce: 'pre',
    resolveId(id) {
      if (/^@agentmux\/(core|host)(?:\/|$)/.test(id)) return workspaceSourceExport(repository, id)
    },
    transform(original, id) {
    const file = relative(root, id.split('?')[0]!)
    const [before, after] = mutant && file === mutationSource ? variants[mutant] : []
    if (before && original.split(before).length !== 2) throw Error('Expected one live Mobile organization mutation anchor')
    let loaded = before && after ? original.replace(before, after) : original
    if (evidence && [source, topicSource, hostOwner, deviceOwner, 'src/MobileApp.tsx', 'src/topics/MobileTopicsSurface.tsx', 'test/topics-owner-fixture.ts'].includes(file)) {
      const record = { file, originalSHA256: hash(original), loadedSHA256: hash(loaded), mutation: before ? mutant : null }
      loaded += `\nimport { appendFileSync as reportLoaded } from 'node:fs'; reportLoaded(${JSON.stringify(evidence)}, ${JSON.stringify(JSON.stringify(record) + '\n')});\n`
    }
    return loaded === original ? undefined : { code: loaded, map: null }
  } }], test: { ...base.test, include: ['test/mobile-topic-organization.test.tsx'], passWithNoTests: false } })
