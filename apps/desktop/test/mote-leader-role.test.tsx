// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { createClientUiRoot } from './helpers/client-ui-render'
import { seedMoteWorkface, scratchWorkspace, moteTopics, defaultAgent } from './fixtures/mote-workface'
import { MoteCooperation } from '../src/renderer/src/components/MoteCooperation'
import { MoteDialogueViewContext, type MoteDialogueView } from '../src/renderer/src/lib/mote-dialogue-view'
import { useAppStore } from '../src/renderer/src/store'
import { PMO_TEAMS_TOPIC_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import { MobileMoteTeamPanel } from '../../mobile/src/navigation/MobileMoteTeam'
import type { MobileMoteTeam } from '../../mobile/src/navigation/mobile-mote-team'
import { SpaceObjectIcon } from '../src/renderer/src/components/SpaceObjectIcon'
import { MobileMoteSpeakerAvatar } from '../../mobile/src/conversation/MobileMoteSpeakerAvatar'
import { MoteIcon } from '../../../packages/client-ui/src/components/MoteIcon'
import { SemanticIcon, createSemanticIconElement, semanticIconHref } from '../../../packages/client-ui/src/theme/icons'
import { GRAPHITE_THEME, previewTheme, mountThemeRuntime } from '../../../packages/client-ui/src/theme'
import { getSemanticIconCatalog } from '../../../packages/client-ui/src/theme/icon-catalog-metadata'
import { api } from '../src/renderer/src/lib/api'

const scope = { workspace: scratchWorkspace, topic: moteTopics.find(t => t.id === PMO_TEAMS_TOPIC_ID)!, rootPath: scratchTopicDirectoryName(PMO_TEAMS_TOPIC_ID) }
const reference = { hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id, groupId: 'mote-group', tabId: 'default-tab', regionId: 'default-region' }
const original = useAppStore.getState()
let element: HTMLDivElement, root: ReturnType<typeof createClientUiRoot>, stopTheme: (() => void) | undefined
beforeEach(() => {
  seedMoteWorkface(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(api.files, 'readPublic').mockResolvedValue({ result: { status: 'missing' } } as never)
  element = document.createElement('div'); document.body.append(element); root = createClientUiRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove(); stopTheme?.(); stopTheme = undefined; useAppStore.setState(original, true); vi.restoreAllMocks() })
function dialogue(change: Record<string, unknown> = {}, unavailable = false): MoteDialogueView {
  return { page: { main: { status: 'ready', identity: { hostId: scope.workspace.hostId, moteId: scope.topic.id }, current: reference, ...change } }, unavailable } as unknown as MoteDialogueView
}
async function desktop(value: MoteDialogueView, mode: 'main' | 'member' = 'main', onMain = vi.fn()) {
  await act(async () => root.render(<MoteDialogueViewContext.Provider value={value}><MoteCooperation scope={scope} active onSelect={() => true} presentation="navigation"
    conversation={{ mode, original: true, onMain, onThreads() {}, onWorkspace() {} }} /></MoteDialogueViewContext.Provider>))
  return onMain
}
const mark = (node: Element | null) => node?.querySelector('svg')?.getAttribute('data-semantic-icon')
it('uses Leader only for this confirmed main role and preserves the original return action', async () => {
  const drafts = useAppStore.getState().agentComposerDrafts
  await desktop(dialogue())
  expect(mark(element.querySelector('.mote-cooperation__team'))).toBe('object.mote-main')
  await act(async () => element.querySelector<HTMLButtonElement>('.mote-cooperation__team')!.click())
  expect(document.querySelector('.mote-cooperation__main strong svg')?.getAttribute('data-semantic-icon')).toBe('object.mote-main')
  expect(document.querySelector('.mote-cooperation__main strong')?.textContent).toContain('主对话')
  const back = await desktop(dialogue(), 'member')
  expect(mark(element.querySelector('.mote-cooperation__team'))).toBe('object.conversations')
  expect(mark(element.querySelector('[aria-label="返回主对话"]'))).toBe('object.mote-main')
  await act(async () => element.querySelector<HTMLButtonElement>('[aria-label="返回主对话"]')!.click())
  expect(back).toHaveBeenCalledOnce()
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})
it.each([
  ['unavailable', {}, true], ['no current', { current: null }, false], ['unknown', { status: 'unavailable' }, false],
  ['other Mote', { identity: { hostId: 'local', moteId: 'other' } }, false],
  ['other Host', { identity: { hostId: 'another-host', moteId: scope.topic.id } }, false]
])('does not label %s as the confirmed Leader', async (_label, change, unavailable) => {
  await desktop(dialogue(change as Record<string, unknown>, unavailable as boolean))
  expect(element.querySelector('[data-semantic-icon="object.mote-main"]')).toBeNull()
  expect(mark(element.querySelector('.mote-cooperation__team'))).toBe('object.conversations')
})
it('the actual mobile team distinguishes confirmed main, retained unknown main and no main without changing navigation', async () => {
  const onMain = vi.fn(), onConfigure = vi.fn()
  const team = { spaceId: 'mote-source', name: 'Research partner', members: [], main: { confirmed: true, reference }, facts: null } as unknown as MobileMoteTeam
  const render = async (value: MobileMoteTeam) => act(async () => root.render(<MobileMoteTeamPanel team={value} issue={null} currentSessionId={null}
    onRefresh={() => {}} onOpen={() => {}} onMain={onMain} onWork={() => {}} onConfigure={onConfigure} />))
  await render(team)
  expect(mark(element.querySelector('.mobile-mote-main-action'))).toBe('object.mote-main')
  await act(async () => element.querySelector<HTMLButtonElement>('.mobile-mote-main-action')!.click()); expect(onMain).toHaveBeenCalledOnce()
  await render({ ...team, main: { ...team.main!, confirmed: false } })
  expect(mark(element.querySelector('.mobile-mote-main-action'))).toBe('object.conversation')
  expect(element.textContent).toContain('角色待核对')
  await render({ ...team, main: undefined })
  expect(element.querySelector('[data-semantic-icon="object.mote-main"]')).toBeNull()
})
it('React and native share the discovered static role and exact theme paths without replacing ordinary Mote', async () => {
  expect(getSemanticIconCatalog().icons.find(item => item.id === 'object.mote-main')?.defaultGlyph).toBe('mote-leader')
  stopTheme = mountThemeRuntime(window, { appAppearance: 'light' })
  previewTheme({ ...GRAPHITE_THEME, id: 'custom.leader-test', icons: { 'object.mote-main': { kind: 'paths', paths: [{ d: 'M4 4H20V20H4Z' }] } } }, window, 'light')
  await act(async () => root.render(<><SemanticIcon name="object.mote-main" size={15} /><MoteIcon size={15} /></>))
  const native = createSemanticIconElement('object.mote-main', document, { size: 15 }); element.append(native)
  const hrefs = [...element.querySelectorAll('[data-semantic-icon="object.mote-main"] use')].map(use => use.getAttribute('href'))
  expect(hrefs).toEqual([semanticIconHref('object.mote-main'), semanticIconHref('object.mote-main')])
  expect(document.getElementById(semanticIconHref('object.mote-main').slice(1))?.querySelector('path')?.getAttribute('d')).toBe('M4 4H20V20H4Z')
  expect(document.getElementById(semanticIconHref('object.mote').slice(1))?.innerHTML).not.toContain('M4 4H20V20H4Z')
  expect(element.querySelector('[data-semantic-icon="object.mote"]')).not.toBeNull()
  expect(element.querySelector('[data-icon-animation]')).toBeNull()
  native.remove()
})

it('keeps saved object avatars and ordinary Mote separate from the main role', async () => {
  await act(async () => root.render(<><SpaceObjectIcon kind="mote" name="Saved identity" manualIcon="book" visible={false} />
    <MobileMoteSpeakerAvatar spaceId="mote-source" name="Saved identity" appearance={{ spaceId: 'mote-source', glyph: 'book' }} />
    <MoteIcon size={16} /><SemanticIcon name="object.mote-main" size={16} /></>))
  expect(element.querySelector('[data-space-icon-source="manual"] svg')?.getAttribute('data-semantic-icon')).toBe('space.book')
  expect(element.querySelector('[data-mote-speaker="mote-source"] svg')?.getAttribute('data-semantic-icon')).toBe('space.book')
  expect(element.querySelectorAll('[data-semantic-icon="object.mote"]')).toHaveLength(1)
  expect(element.querySelectorAll('[data-semantic-icon="object.mote-main"]')).toHaveLength(1)
})
