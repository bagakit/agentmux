// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { composerDOM } from './helpers/composer-dom-fixture'
import { PromotionSettingsPane } from '../src/renderer/src/components/settings/PromotionSettingsPane'
import { MoteDirectorySettingsPane } from '../src/renderer/src/components/settings/MoteDirectorySettingsPane'
import { TopicPromotionDialog } from '../src/renderer/src/components/TopicPromotionDialog'
import { TopicActionsMenu } from '../src/renderer/src/components/TopicContextMenu'
import { moteSettingsModule } from '../src/renderer/src/components/settings/modules/mote'
import { motePromotionSettingsModule } from '../src/renderer/src/components/settings/modules/topic'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import * as floating from '../src/renderer/src/lib/pmo-teams-topic-floating'

const dom = composerDOM()
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === text)!

it('Promotion presents Mote as the destination and uses the original directory entry', async () => {
  const open = vi.spyOn(floating, 'requestPmoTeamsTopicFloatingOpen').mockImplementation(() => {}), close = vi.fn()
  await dom.render(<PromotionSettingsPane config={useAppStore.getState().config!} onClose={close} />)
  expect(dom.container.querySelector('[data-settings-field=agent-promotion]')?.getAttribute('aria-label')).toBe('Agent → Mote')
  expect(dom.container.textContent).toContain('takes over the original work in a Thread')
  expect(dom.container.querySelector('[data-settings-field=topic-directory]')?.getAttribute('aria-label')).toBe('Topic → Mote')
  expect([...dom.container.querySelectorAll('.promotion-path__route')].map(node => node.textContent)).toEqual(['Topic → Mote', 'Agent → Existing Mote', 'Agent → New Mote'])
  expect([...dom.container.querySelectorAll('.promotion-path dt strong')].map(node => node.textContent)).toEqual(['Promote the Topic', 'Continue in a Mote', 'Create a Mote'])
  expect(dom.container.textContent).toContain('Your original Agent session and work stay available.')
  expect(dom.container.textContent).not.toContain('same Agent and conversation continue in a Mote with its own space')
  await act(async () => button('Open Motes').click())
  expect(close).toHaveBeenCalledOnce(); expect(open).toHaveBeenCalledOnce()
  expect(motePromotionSettingsModule.searchTargets.find(target => target.id === 'agent-promotion')?.title).toBe('Agent → Mote')
  expect(motePromotionSettingsModule.searchTargets.map(target => target.id)).toEqual(['promotion.enabled', 'topic-directory', 'agent-promotion', 'mote-configuration'])
  expect(`${motePromotionSettingsModule.description} ${motePromotionSettingsModule.keywords}`).not.toMatch(/handson|transfer|转岗/i)
})

it('the original directory settings retain their owner and identify the global roster as Motes', async () => {
  const open = vi.fn(), save = vi.fn()
  await dom.render(<MoteDirectorySettingsPane view="collaborators" avatarSize={45} onSave={save} onOpen={open} />)
  expect(moteSettingsModule.title).toBe('Motes')
  await act(async () => button('Open Motes').click())
  expect(open).toHaveBeenCalledOnce(); expect(save).not.toHaveBeenCalled()
})

it('the actual Topic menu names the Mote result and preserves its Promotion action', async () => {
  const promote = vi.fn(), noop = () => {}
  await dom.render(<TopicActionsMenu title="Original direction" pinned={false} onPromote={promote}
    onCopyPath={noop} onCopyLink={noop} onRename={noop} onReveal={noop} onTogglePin={noop} onEditWiki={noop} />)
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Actions for Original direction"]')!
  await act(async () => { trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); trigger.click() })
  const action = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(node => node.textContent?.trim() === 'Promote to Mote…')
  expect(action).toBeDefined()
  expect(action!.querySelector('svg')?.getAttribute('data-semantic-icon')).toBe('object.promotion')
  await act(async () => action!.click())
  await vi.waitFor(() => expect(promote).toHaveBeenCalledOnce())
})

it('Topic promotion continues a frozen original operation when new promotions are disabled', async () => {
  useAppStore.setState(state => ({ config: { ...state.config!, promotion: { enabled: false } } }))
  const partial = { operationId: 'original-topic-operation', topicId: 'original-topic', state: 'partial', stage: 'spatial',
    topic: null, moteSpaceId: null, unavailable: [], diskDurability: 'confirmed' }
  const call = vi.spyOn(api.topics, 'call').mockResolvedValue({ promotion: partial } as never)
  await dom.render(<TopicPromotionDialog target={{ topicId: partial.topicId, title: 'Original direction' }} onClose={() => {}} onPromoted={() => {}} />)
  expect(button('继续晋升').disabled).toBe(false)
  expect(document.querySelector('.topic-promotion__journey')?.textContent).toContain('MOTE')
  await act(async () => button('继续晋升').click())
  expect(call).toHaveBeenLastCalledWith('topic.promote.apply', { topicId: partial.topicId, operationId: partial.operationId })
})
