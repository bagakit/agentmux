// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { ProfileSettingsPane } from '../src/renderer/src/components/settings/ProfileSettingsPane'
import { ConversationMessageAvatar } from '../src/renderer/src/components/ConversationMessageAvatar'
import { ConversationSpeakerAvatar } from '../src/renderer/src/components/ConversationSpeakerAvatar'
import { useAppStore } from '../src/renderer/src/store'
import { DEFAULT_USER_PROFILE } from '@agentmux/host/mote-model'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { renderToStaticMarkup } from 'react-dom/server'

const dom = composerDOM()
beforeEach(() => useAppStore.setState({ config: composerConfig, loading: false }))
async function input(label: string, value: string) {
  const node = dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement>('[aria-label="' + label + '"]')!
  expect(node?.isConnected).toBe(true)
  await act(async () => {
    Object.getOwnPropertyDescriptor(node.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
    node.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

it('preserves typed input after an awaited save and keeps conflicting drafts', async () => {
  let release!: () => void
  const onSave = vi.fn(async () => new Promise<void>(resolve => { release = resolve }))
  await dom.render(<ProfileSettingsPane profile={undefined} onSave={onSave} />)
  await input('Display name', 'Alex')
  await input('About you and how you work', 'Original context')
  const save = dom.container.querySelector<HTMLButtonElement>('[data-settings-save-bar] button')!
  await act(async () => save.click())
  expect(onSave).toHaveBeenCalledWith({ ...DEFAULT_USER_PROFILE, displayName: 'Alex', about: 'Original context' }, DEFAULT_USER_PROFILE)
  await input('About you and how you work', 'Typed while saving')
  await act(async () => release())
  expect(dom.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Typed while saving')
  expect(save.disabled).toBe(false)
  onSave.mockRejectedValueOnce(new Error('profile.about changed since editing'))
  await act(async () => save.click())
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('profile.about')
  expect(save.disabled).toBe(false)
  expect(dom.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Typed while saving')
})

it('saved external clean fields refresh while dirty fields retain their authored baseline', async () => {
  const onSave = vi.fn(async () => {})
  await dom.render(<ProfileSettingsPane profile={undefined} onSave={onSave} />)
  await input('Display name', 'My draft')
  await dom.render(<ProfileSettingsPane profile={{ ...DEFAULT_USER_PROFILE, displayName: 'External name', about: 'External context' }} onSave={onSave} />)
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Display name"]')!.value).toBe('My draft')
  expect(dom.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('External context')
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-settings-save-bar] button')!.click())
  expect(onSave).toHaveBeenCalledWith({ ...DEFAULT_USER_PROFILE, displayName: 'My draft', about: 'External context' }, { ...DEFAULT_USER_PROFILE, about: 'External context' })
})

it('the real message consumer observes the human avatar, preserves recorded identity, and keeps other roles pure', async () => {
  const avatar = 'data:image/png;base64,controlled-image'
  useAppStore.setState({ config: { ...composerConfig, profile: { ...DEFAULT_USER_PROFILE, avatar } } })
  const speaker = { role: 'human' as const, id: 'human' }
  await dom.render(<ConversationMessageAvatar speaker={speaker} name="You" />)
  expect(dom.container.querySelector('img')?.getAttribute('src')).toBe(avatar)
  expect(dom.container.querySelector('[data-speaker-id]')?.getAttribute('data-speaker-id')).toBe('human')
  expect(dom.container.querySelector('[role=img]')?.getAttribute('aria-label')).toBe('You')
  for (const role of ['unknown', 'system'] as const) {
    const html = renderToStaticMarkup(<ConversationSpeakerAvatar speaker={{ role, id: role }} name={role} humanAvatar={avatar} />)
    expect(html).not.toContain(avatar)
    expect(html).toContain('data-speaker-id="' + role + '"')
  }
})

it('previews only the text a new Agent would receive after saving, without changing the saved profile', async () => {
  const onSave = vi.fn(async () => {})
  const profile = { ...DEFAULT_USER_PROFILE, avatar: 'data:image/png;base64,YQ==' }
  await dom.render(<ProfileSettingsPane profile={profile} onSave={onSave} />)
  const preview = () => dom.container.querySelector('details pre')?.textContent
  const toggle = () => dom.click('[data-settings-field="profile-sharing"] input')
  await toggle()
  expect(preview()).toBeUndefined()
  expect(dom.container.textContent).toContain('Add a name')
  await input('Display name', '  Rui  ')
  await input('About you and how you work', 'Review decisions first.')
  expect(preview()).toBe('User-provided profile for this machine:\nPreferred name: Rui\nBackground and working preferences:\nReview decisions first.')
  expect(dom.container.querySelector('summary')?.textContent).toContain('after saving')
  await toggle()
  expect(preview()).toBeUndefined()
  expect(onSave).not.toHaveBeenCalled()
})

it('explains both sharing paths and keeps the saved introduction when sharing is turned off', async () => {
  const profile = { ...DEFAULT_USER_PROFILE, displayName: 'Rui', about: 'Review decisions first.', shareWithAgents: true }
  const onSave = vi.fn(async () => {})
  await dom.render(<ProfileSettingsPane profile={profile} onSave={onSave} />)
  const sharing = dom.container.querySelector<HTMLInputElement>('[data-settings-field="profile-sharing"] [role="switch"]')!
  const description = () => sharing.getAttribute('aria-describedby')!.split(' ').map(id => document.getElementById(id)!.textContent).join(' ')
  expect(sharing.getAttribute('aria-label')).toBe('Share with new agents and Motes')
  expect(sharing.closest('label')?.querySelector('strong')?.textContent).toBe(sharing.getAttribute('aria-label'))
  expect(description()).toContain('snapshot of your saved name and introduction at launch')
  expect(description()).toContain('current private Main can look up the latest saved text')
  expect(description()).toContain('any enabled subscription, including metadata-only and history-only subscriptions')
  expect(dom.container.querySelector('summary')?.textContent).toBe('Preview launch snapshot')
  await act(async () => sharing.click())
  expect(description()).toContain('stops new snapshots and leaves Main lookups empty')
  expect(description()).toContain('Existing conversations keep their copies')
  expect(description()).toContain('settings access')
  expect(dom.container.querySelector('details pre')).toBeNull()
  expect(onSave).not.toHaveBeenCalled()
  await dom.click('[data-settings-save-bar] button')
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ ...profile, shareWithAgents: false }, profile)
})
