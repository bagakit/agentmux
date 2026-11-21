import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from '../vitest.config'

const root = resolve(import.meta.dirname, '..')
const variants = {
  'forget-topic-source': ['if (source.rpc !== rpc)', 'if (false)'],
  'accept-partial-move': ['found.categorySpaceIds.length === 1 && found.categorySpaceIds[0] === destination.spaceId', 'found.categorySpaceIds.includes(destination.spaceId)'],
  'keep-first-action': ["    if (current && current.rpc === rpc && actionKey", "    if (current) { setScreen('editor'); return }\n    if (current && current.rpc === rpc && actionKey"],
  'move-targets-current-source': ['draft.destinations.map(value => <option', 'categories.map(value => <option'],
  'allow-repeat-confirmed': ["phase: matched ? 'settled' : 'unknown',\n          spatialRevision: found?.spatialRevision ?? current.spatialRevision, checked: !matched && canContinue,",
    "phase: 'unknown',\n          spatialRevision: found?.spatialRevision ?? current.spatialRevision, checked: matched || canContinue,"],
  'hide-original-target': ['const target = original ? targetName(original) : null', 'const target = null'],
  'replace-unknown': ["if (current && (current.phase !== 'editing' || hasChanges(current)))", "if (current && current.phase === 'editing' && hasChanges(current))"],
} as const
const mutant = process.env.MOBILE_TOPIC_ORGANIZATION_MUTANT as keyof typeof variants | undefined
const evidence = process.env.MOBILE_TOPIC_ORGANIZATION_LOADED
if (mutant && !variants[mutant]) throw Error('Unknown organization mutation')
const source = 'src/topics/MobileTopicOrganization.tsx'
const hostOwner = '../host/src/topic-knowledge.ts'
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
export default defineConfig({ ...base, root,
  resolve: { ...base.resolve, alias: [...base.resolve.alias, { find: '@agentmux/host/topic-knowledge', replacement: resolve(root, hostOwner) }] },
  plugins: [...base.plugins ?? [], { name: 'mobile-topic-organization-loaded-source', enforce: 'pre', transform(original, id) {
    const file = relative(root, id.split('?')[0]!)
    const [before, after] = mutant && file === source ? variants[mutant] : []
    if (before && original.split(before).length !== 2) throw Error('Expected one live Mobile organization mutation anchor')
    let loaded = before && after ? original.replace(before, after) : original
    if (evidence && [source, hostOwner, 'src/MobileApp.tsx', 'src/topics/MobileTopicsSurface.tsx', 'test/topics-owner-fixture.ts'].includes(file)) {
      const record = { file, originalSHA256: hash(original), loadedSHA256: hash(loaded), mutation: before ? mutant : null }
      loaded += `\nimport { appendFileSync as reportLoaded } from 'node:fs'; reportLoaded(${JSON.stringify(evidence)}, ${JSON.stringify(JSON.stringify(record) + '\n')});\n`
    }
    return loaded === original ? undefined : { code: loaded, map: null }
  } }], test: { ...base.test, include: ['test/mobile-topic-organization.test.tsx'], passWithNoTests: false } })
