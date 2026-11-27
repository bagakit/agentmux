import { strict as assert } from 'node:assert'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from './vitest.launch-choice-details.config.mts'

const root = resolve(import.meta.dirname, '../../..')
const mutations = {
  'discard-note-choice': ['apps/desktop/src/renderer/src/components/ConversationRecallCard.tsx', 'void capture(selected)', 'void capture()'],
  'expose-record-id': ['apps/desktop/src/renderer/src/components/ConversationLandmarks.tsx', '<details className="conversation-landmark__provenance">', '<details open className="conversation-landmark__provenance">'],
  'detach-knowledge': ['packages/client-ui/src/components/ConversationActionMenu.tsx', 'return target ? createPortal(children(), target) : null', "return target && section !== 'knowledge' ? createPortal(children(), target) : null"],
  'retarget-passage': ['packages/client-ui/src/components/ConversationActionMenu.tsx', 'range.selectNodeContents(node)', 'range.selectNodeContents(part)'],
  'detach-reply': ['packages/client-ui/src/components/ConversationReactionActions.tsx', 'onSelect={() => { void send(definition) }}', 'onSelect={() => {}}']
} as const
export default defineConfig({ ...base, plugins: [...(base.plugins ?? []), {
  name: 'actual-message-menu-mutations', enforce: 'pre', transform(input, id) {
    const name = process.env.AMUX_MESSAGE_MENU_MUTATION as keyof typeof mutations | undefined
    if (!name) return
    const [path, needle, replacement] = mutations[name]
    if (relative(root, id.split('?')[0]!) !== path) return
    assert.equal(input.split(needle).length, 2)
    const changed = input.replace(needle, replacement)
    assert.notEqual(changed, input)
    if (process.env.AMUX_MESSAGE_MENU_HITS) appendFileSync(process.env.AMUX_MESSAGE_MENU_HITS, name + ' ' + path + '\n')
    return { code: changed, map: null }
  }
}], test: { ...base.test, include: ['apps/desktop/test/conversation-landmarks.test.tsx',
  'apps/desktop/test/session-pane-reactions.integration.test.tsx', 'apps/desktop/test/recall-knowledge-cards.test.tsx'], passWithNoTests: false, fileParallelism: false } })
