// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { expect, it, vi } from 'vitest'
import { expandSemanticReferences } from '@agentmux/client-ui/composer-semantic-reference'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'
import { installFocusDirectorySource } from './helpers/focus-agent-directory-source'

const dom = composerDOM()

it('chooses a pinned source-only Agent and keeps the colliding local SID readable in the original message editor', async () => {
  installFocusDirectorySource()
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
  const member = vi.spyOn(api.spaceMounts, 'member'), watch = vi.spyOn(api.spaceMounts, 'watch')
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const editor = dom.container.querySelector<HTMLElement & { editor: Editor }>('[role="textbox"]')!.editor
  const options = () => [...document.querySelectorAll<HTMLButtonElement>('.composer__suggestions [role="option"]')]
  const show = async (text: string) => {
    await act(async () => {
      editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
      editor.commands.setTextSelection(text.length + 1)
    })
  }
  await show('@same')
  await vi.waitFor(() => expect(options()).toHaveLength(2))
  expect(options().find(option => option.textContent?.includes('Local task'))?.disabled).toBe(true)
  expect(options().find(option => option.textContent?.includes('remote-worker'))?.disabled).toBe(false)
  await show('@investig')
  await vi.waitFor(() => expect(options()).toHaveLength(1))
  expect(options()[0]?.querySelector('[aria-label="Pinned"]')).not.toBeNull()
  await act(async () => options()[0]!.click())
  expect(expandSemanticReferences(dom.draft()!).trim()).toBe('amux://host/remote-worker/agent/pinned-foreign?runtime=worker-runtime')
  expect(watch).not.toHaveBeenCalled()
  expect(member).not.toHaveBeenCalled()
})
