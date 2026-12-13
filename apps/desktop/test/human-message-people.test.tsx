// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { MessageTimeline } from '../src/renderer/src/components/human-context/MessageTimeline'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const source = { adapterId: 'fixture', accountId: 'account', channelId: 'chat' }
const item: HumanSource = { source, revision: 'v1', enabled: true, retention: 'full',
  coverage: 'partial', issue: null, collectedAt: null, more: false, range: null }
const avatarDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function history() {
  return vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => {
    if (method !== 'context.history') throw Error('Unexpected action ' + method)
    const people = [{ senderId: 'writer', name: 'Maya', avatarDataUrl, observedAt: 1200 }]
    const row = { id: 'msg', at: 1000, sequence: 1, text: 'Hello', truncated: false, kind: 'text', senderId: 'writer' }
    return { source, events: [row], next: null, ...('rich' in input && input.rich && { people }) } as UserContextResultMap[M]
  })
}

it('opens a sender profile from local history with no additional lookups', async () => {
  const call = history()
  await dom.render(<MessageTimeline item={{ ...item, canReadRichHistory: true }} collected={false} />)
  expect(dom.container.querySelector('.hi-sender-avatar img')?.getAttribute('src')).toBe(avatarDataUrl)
  await dom.click('[aria-label="View profile · Maya"]')
  expect(document.querySelector('.hi-profile-card')?.textContent).toContain('fixture · writer')
  expect(document.querySelector('.hi-profile-card img')?.getAttribute('src')).toBe(avatarDataUrl)
  expect(call).toHaveBeenCalledTimes(1)
})

it('keeps readable initials and a plain sender label with an older Host', async () => {
  const call = history()
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(dom.container.querySelector('.hi-sender-avatar')?.textContent).toBe('WR')
  expect(dom.container.querySelector('.hi-profile-trigger')).toBeNull()
  expect(call).toHaveBeenCalledTimes(1)
})
