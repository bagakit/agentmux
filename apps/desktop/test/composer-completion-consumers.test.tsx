import { fixturePath as _historyFixturePath } from "../../../test/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { emptyNotebookState } from '@agentmux/core/notebook-catalog'
import type { Editor } from '@tiptap/core'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { defineAgentProvider } from '../../../packages/core/src/agent-provider'
import { createCodexProvider } from '../../../packages/core/src/providers/codex'
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { renderScheduleCopy } from '../src/renderer/src/components/automation/AutomationEntry'
import { agentScheduleTarget } from '../src/renderer/src/lib/schedule-draft'
import { deferred } from './helpers/deferred'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { api } from '../src/renderer/src/lib/api'
import { isMacPlatform } from '../src/renderer/src/lib/host-platform'
import { installFocusDirectorySource } from './helpers/focus-agent-directory-source'
import * as sourceModel from '../src/renderer/src/lib/focus-source-model'
import * as speakerMetadata from '../src/renderer/src/lib/conversation-sender-details'
import { expandSemanticReferences, parseComposerDraft } from '@agentmux/client-ui/composer-semantic-reference'
import { previewVisibility } from './helpers/preview-visibility'
import { composerDOM, composerConfig, composerSession } from './helpers/composer-dom-fixture'

const provider = createCodexProvider(defineAgentProvider).catalog
const catalog = [{ ...provider, composer: { skillRoots: provider.composer?.skillRoots ?? [],
  commands: [{ text: '/status', description: 'Status' }, { text: '/context', description: 'Provider context command' }] } }]
const dom = composerDOM()
const editor = () => dom.container.querySelector<HTMLElement & { editor: Editor }>('[role="textbox"]')!.editor
const wait = async (assert: () => void) => { await vi.waitFor(async () => { await act(async () => {}); assert() }) }
async function text(value: string, caret = value.length) {
  await act(async () => { editor().commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: value ? [{ type: 'text', text: value }] : [] }] }); editor().commands.setTextSelection(caret + 1) })
}
const options = () => [...document.querySelectorAll<HTMLButtonElement>('.composer__suggestions [role="option"]')]
async function choose(find: (button: HTMLButtonElement) => boolean) {
  await wait(() => expect(options().some(find), options().map(item => item.textContent).join('\n')).toBe(true))
  await act(async () => options().find(find)!.click())
}
beforeEach(() => {
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  vi.spyOn(api.browser, 'listTargets').mockResolvedValue({ targets: [], coverage: 'complete' } as Awaited<ReturnType<typeof api.browser.listTargets>>)
  vi.spyOn(api.browser, 'onTargetsChanged').mockReturnValue(() => {})
  vi.spyOn(api.capsules, 'call').mockResolvedValue({ capsules: [], issues: [] })
  vi.spyOn(api.notebooks, 'readLibrary').mockRejectedValue(new Error('Notes offline'))
  vi.spyOn(api.notebooks, 'onChange').mockReturnValue(() => {})
  vi.spyOn(api.files, 'list').mockResolvedValue({ status: 'listed', files: [], complete: true, partialReason: null, omitted: 'none' })
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([{ path: 'src', name: 'src', isDirectory: true, isSymlink: false }, { path: 'notes.md', name: 'notes.md', isDirectory: false, isSymlink: false }])
  vi.spyOn(api.ui, 'listAgentSkills').mockResolvedValue([{ name: 'review', path: _historyFixturePath("original/skills/review/SKILL.md"), description: 'Original project skill', source: 'project' }])
  vi.spyOn(api.ui, 'listWorkspaceSkills').mockResolvedValue([{ name: 'review', path: _historyFixturePath("original/skills/review/SKILL.md"), description: 'Original project skill', source: 'project' }])
  vi.spyOn(useAppStore.getState(), 'prewarmTerminal').mockResolvedValue(undefined)
  vi.spyOn(useAppStore.getState(), 'releaseWarmTerminal').mockResolvedValue(undefined)
  vi.spyOn(useAppStore.getState(), 'detectExecutors').mockResolvedValue(undefined)
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  useAppStore.setState({ providerCatalog: catalog, providerCatalogsByHost: { local: catalog },
    sessions: [composerSession(), composerSession('peer-one'), composerSession('peer-two')],
    agentNames: { 'peer-one': 'Review Agent', 'peer-two': 'Review Agent' }, agentComposerDrafts: { 'agent-1': '' }, timelines: {},
    config: { ...composerConfig, composerShortcuts: [{ id: 'shortcut', keyword: 'brief', label: 'Write a brief', body: 'Exact original prompt' }] } })
})

async function historySession(...entries: string[]) {
  useAppStore.setState({ agentComposerHistory: { 'agent-1': entries }, agentComposerHistoryNavigation: {},
    agentComposerDrafts: { 'agent-1': 'Keep draft' } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await act(async () => { editor().view.dom.focus(); editor().commands.setTextSelection(4) })
}

const pressActive = (key: string, repeat = false) => dom.press(key, { repeat }, document.activeElement as HTMLElement)

it.each(['open', 'closed'])('keeps the first Up key while unfiltered history loads after a completed %s mailbox search', async mode => {
  const gate = deferred<void>()
  let delayed = false
  const reads = vi.spyOn(api.sessions, 'readHistory').mockImplementation(async (reference, input) => {
    const recalling = !input.query && delayed
    if (recalling) await gate.promise
    const body = 'Earlier unfiltered message'
    const userMessages = recalling && input.source === 'captured' ? [{
      id: 'captured:earlier', rawId: 'earlier', agentSessionId: reference.agentSessionId,
      source: { kind: 'captured' as const, submissionId: 'earlier' }, author: { kind: 'human' as const },
      publicContent: 'confirmed' as const, content: body, contentParts: [{ kind: 'text' as const, text: body }]
    }] : []
    return { ...reference, source: input.source, kind: 'user-message', revision: 'a'.repeat(64), order: 'newest-first',
      availability: userMessages.length ? 'available' : 'empty', items: [], userMessages, budgetBytes: 128 * 1024,
      scan: { examined: userMessages.length, complete: true }, nextCursor: null }
  })
  await historySession()
  const panel = dom.container.querySelector<HTMLElement>('.composer-mailbox')!
  for (const [type, newState] of [['beforetoggle', 'open'], ['toggle', 'open']] as const)
    await act(async () => panel.dispatchEvent(Object.assign(new Event(type), { newState })))
  await dom.click('[role="tab"][id$="-user-tab"]')
  const field = panel.querySelector<HTMLInputElement>('.input-history input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'no-match')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(reads.mock.calls.slice(-2).map(([, input]) => input.query)).toEqual(['no-match', 'no-match'])
  await act(async () => {
    if (mode === 'closed') panel.dispatchEvent(Object.assign(new Event('toggle'), { newState: 'closed' }))
    editor().view.dom.focus()
    editor().commands.setTextSelection(4)
  })
  reads.mockClear()
  delayed = true
  const event = await dom.press('ArrowUp')
  expect(reads.mock.calls.map(([, input]) => input.query)).toEqual(['', ''])
  expect(event.defaultPrevented).toBe(true)
  expect(editor().state.selection.from).toBe(4)
  expect(dom.editorText()).toBe('Keep draft')
  await act(async () => gate.resolve())
  await wait(() => expect(dom.editorText()).toBe('Earlier unfiltered message'))
  await dom.press('ArrowDown')
  expect(dom.editorText()).toBe('Keep draft')
  expect(editor().state.selection.from).toBe(4)
})

it('keeps repeated arrows in history across commands, prompts, mentions, skills and materials without querying them', async () => {
  const entries = ['older', '@Review', '$rev', '&', 'brief', '/status']
  await historySession(...entries)
  for (const [key, values] of [['ArrowUp', entries.slice().reverse()], ['ArrowDown', [...entries.slice(1), 'Keep draft']]] as const) {
    for (const [index, value] of values.entries()) {
      await pressActive(key, index > 0)
      expect(editor().getText()).toBe(value)
      expect(document.querySelector('.composer-completion-popover')).toBeNull()
      expect(document.activeElement).toBe(editor().view.dom)
      expect(dom.draft()).toBe('Keep draft')
    }
  }
  expect(editor().state.selection.from).toBe(4)
  expect(api.ui.listAgentSkills).not.toHaveBeenCalled()
  expect(api.files.readDirectory).not.toHaveBeenCalled()
  expect(api.browser.listTargets).not.toHaveBeenCalled()
})

it('preserves the first IME edit of a history preview, its selection and Undo across another round trip', async () => {
  await historySession('before after')
  await pressActive('ArrowUp')
  const input = editor().view.dom
  await act(async () => { editor().commands.setTextSelection(8) })
  await act(async () => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
  await act(async () => { editor().commands.insertContent('今天') })
  await act(async () => { input.dispatchEvent(new CompositionEvent('compositionend', { data: '今天', bubbles: true })) })
  expect(dom.draft()).toBe('before 今天after')
  expect(editor().state.selection.from).toBe(10)
  await pressActive('ArrowUp')
  expect(editor().getText()).toBe('before after')
  await pressActive('ArrowDown')
  expect(editor().getText()).toBe('before 今天after')
  expect(editor().state.selection.from).toBe(10)
  await act(async () => { expect(editor().commands.undo()).toBe(true) })
  expect(dom.draft()).toBe('before after')
})

it('does not expand a prompt with Tab during history preview', async () => {
  await historySession('brief')
  await pressActive('ArrowUp')
  await pressActive('Tab')
  expect(editor().getText()).toBe('brief')
  expect(dom.draft()).toBe('Keep draft')
})

it('does not query the last history preview during restore and resumes completion on the first edit', async () => {
  await historySession('$re')
  await pressActive('ArrowUp')
  await pressActive('ArrowDown')
  expect(editor().getText()).toBe('Keep draft')
  expect(api.ui.listAgentSkills).not.toHaveBeenCalled()
  await pressActive('ArrowUp')
  await act(async () => { editor().commands.insertContent('v') })
  await wait(() => expect(options()).toHaveLength(1))
  expect(dom.draft()).toBe('$rev')
  await pressActive('ArrowDown')
  expect(document.activeElement).toBe(options()[0])
  await pressActive('Escape')
  await pressActive('ArrowUp')
  expect(editor().getText()).toBe('$re')
  expect(document.querySelector('.composer-completion-popover')).toBeNull()
})

it.each(['loading', 'failure'])('keeps history behind a visible skill %s panel until Escape', async phase => {
  const skills = vi.mocked(api.ui.listAgentSkills)
  if (phase === 'loading') skills.mockReturnValue(new Promise(() => {}))
  else skills.mockRejectedValue(new Error('Skills offline'))
  await historySession('older')
  await text('$')
  await wait(() => expect(document.querySelector('.composer-completion-popover')?.textContent).toContain(phase === 'loading' ? 'Reading skills' : 'Retry'))
  await pressActive('ArrowUp')
  expect(editor().getText()).toBe('$')
  await pressActive('Escape')
  await pressActive('ArrowUp')
  expect(editor().getText()).toBe('older')
})

it('allows history without matches and leaves an explicit toolbar choice available on a preview', async () => {
  await historySession('/status')
  await text('/no-such-command')
  await pressActive('ArrowUp')
  expect(editor().getText()).toBe('/status')
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Choose a command"]')
  await wait(() => expect(document.querySelector('.search-choice [data-choice]')).toBeTruthy())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[data-choice]')].find(item => item.textContent?.includes('/context'))!.click())
  expect(expandSemanticReferences(dom.draft()!)).toContain('/context')
})

it('keeps a pending toolbar choice out of history even with identical text and ignores its result after Escape', async () => {
  const note = slowNote()
  await historySession('older', 'Keep draft')
  await act(async () => { editor().commands.setTextSelection('Keep draft'.length + 1) })
  await dom.click('.composer-tool--mode')
  await pickMaterial('Plan')
  await wait(() => expect(document.body.textContent).toContain('Preparing reference'))
  await pressActive('ArrowUp')
  expect(useAppStore.getState().agentComposerHistoryNavigation['agent-1']).toBeUndefined()
  await pressActive('Escape')
  await pressActive('ArrowUp')
  await pressActive('ArrowUp')
  await act(async () => note.finish())
  expect(editor().getText()).toBe('older')
  expect(dom.draft()).toBe('Keep draft')
})

it('actual Session uses the original skill owner at an interior caret, preserves following text and Undo, and tool selection emits the same payload', async () => {
  const dispatch = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('left $rev right', 'left $rev'.length)
  await choose(button => button.querySelector('small')?.textContent === 'Original project skill')
  const typed = expandSemanticReferences(dom.draft()!)
  expect(typed).toBe(("left @" + _historyFixturePath("original/skills/review/SKILL.md") + " right"))
  await act(async () => { expect(editor().commands.undo()).toBe(true) })
  expect(dom.draft()).toBe('left $rev right')
  await text('left  right', 5)
  await dom.click('.composer-tool--mode')
  const skill = dom.container.querySelector('[aria-label="Choose a skill"]')!
  await act(async () => skill.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  await wait(() => expect(document.querySelector('.search-choice[role="dialog"]')?.textContent).toContain('Original project skill'))
  await act(async () => [...document.querySelectorAll<HTMLElement>('button[data-choice]')].find(item => item.textContent?.includes('Original project skill'))!.click())
  expect(expandSemanticReferences(dom.draft()!)).toBe(("left @" + _historyFixturePath("original/skills/review/SKILL.md") + " right"))
  expect(dispatch).not.toHaveBeenCalled()
})

it('distinguishes equally named skills without displacing their descriptions or changing the selected reference', async () => {
  const skills = (['project', 'user'] as const).map(source => ({
    source, name: 'review', description: 'Inspect changes', path: _historyFixturePath(source + '/review/SKILL.md')
  }))
  vi.mocked(api.ui.listAgentSkills).mockResolvedValue(skills)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('$rev')
  await wait(() => expect(options()).toHaveLength(2))
  expect(options().map(item => item.querySelector('small')?.textContent)).toEqual(['Inspect changes', 'Inspect changes'])
  expect(options().map(item => item.querySelector('.composer__suggestion-label')?.textContent)).toEqual([
    'review · Project · ' + skills[0]!.path, 'review · User · ' + skills[1]!.path
  ])
  await choose(button => button.querySelector('.composer__suggestion-context')?.textContent?.startsWith(' · User · ') ?? false)
  expect(expandSemanticReferences(dom.draft()!).trim()).toBe('@' + skills[1]!.path)
})

it('original command tools search the visible prompt label and keep working when quick-input prefixes are disabled', async () => {
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  useAppStore.setState({ config: { ...useAppStore.getState().config!, messageToolCompletion: { command: null, skill: null, reference: null, keywords: false } } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('Original draft', 0)
  await dom.click('.composer-tool--mode')
  const trigger = dom.container.querySelector<HTMLElement>('[aria-label="Choose a command"]')!
  await act(async () => trigger.click())
  expect(document.querySelector('.search-choice .composer-picker-help')?.textContent).toContain('saved prompt')
  expect(document.querySelector('.search-choice .composer-picker-help kbd')).toBeNull()
  const input = document.querySelector<HTMLInputElement>('[aria-label="Find commands"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Write a')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const items = [...document.querySelectorAll<HTMLElement>('[role="dialog"] [data-choice]')]
  expect(items).toHaveLength(1)
  expect(items[0]!.textContent).toContain('Write a brief')
  await act(async () => items[0]!.click())
  expect(expandSemanticReferences(dom.draft()!)).toBe('Exact original prompt Original draft')
  expect(send).not.toHaveBeenCalled()
})

it('actual Session disambiguates same-name Agent references by original identity without navigation, dispatch or queue changes', async () => {
  const open = vi.spyOn(api.ui, 'openObjectLink').mockResolvedValue(undefined)
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  const originalQueue = { operationId: 'unchanged', runId: 'run-agent-1', text: 'Original uncertain text', status: 'deferred' as const, inputIntakeStarted: true as const }
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [originalQueue] } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('before @Review after', 'before @Review'.length)
  await choose(button => button.textContent?.includes('peer-two') ?? false)
  const chosen = parseComposerDraft(dom.draft()!).filter(part => 'reference' in part)
  expect(chosen).toHaveLength(1)
  expect(chosen[0]).toMatchObject({ reference: { kind: 'agent', label: 'Review Agent', reference: 'amux://agent/peer-two' } })
  expect(expandSemanticReferences(dom.draft()!)).toBe('before amux://agent/peer-two after')
  expect(open).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual([originalQueue])
  await act(async () => editor().commands.undo()); expect(dom.draft()).toBe('before @Review after')
})

it('configured command prefix keeps Provider syntax; turning a quick input off preserves ordinary Send and the written text', async () => {
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  useAppStore.setState({ config: { ...useAppStore.getState().config!, messageToolCompletion: { command: '!', skill: '%', reference: '#', keywords: false } } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('!cont')
  await choose(button => button.textContent?.includes('/context') ?? false)
  expect(dom.draft()).toBe('/context ')
  await text('#Review')
  await wait(() => expect(options().length).toBe(2))
  await act(async () => useAppStore.setState({ config: { ...useAppStore.getState().config!, messageToolCompletion: { command: '!', skill: '%', reference: null, keywords: false } } }))
  await wait(() => expect(options()).toHaveLength(0))
  expect(dom.draft()).toBe('#Review')
  await act(async () => editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })))
  expect(send).toHaveBeenCalledWith('agent-1', '#Review', expect.any(Function), 'manual', undefined, expect.objectContaining({ inputImages: [], originalSession: expect.objectContaining({ id: 'agent-1' }) }))
})

it('a failed directory read keeps exact Agent choices and ordinary draft editing; directory selection reads only its original child path', async () => {
  const directory = vi.mocked(api.files.readDirectory)
  directory.mockRejectedValueOnce(new Error('Original workspace unavailable'))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('@Review')
  await wait(() => expect(options()).toHaveLength(2))
  expect(directory).not.toHaveBeenCalled()
  expect(api.browser.listTargets).not.toHaveBeenCalled()
  expect(api.capsules.call).not.toHaveBeenCalled()
  expect(api.notebooks.readLibrary).not.toHaveBeenCalled()
  await text('&src')
  await wait(() => expect(document.body.textContent).toContain('Original workspace unavailable'))
  expect(options().some(button => button.textContent?.includes('Review Agent'))).toBe(false)
  const retry = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Retry' && button.parentElement?.textContent?.includes('Original workspace unavailable'))
  await act(async () => retry!.click())
  await choose(button => button.textContent?.includes('src') ?? false)
  await wait(() => expect(directory).toHaveBeenCalledWith('workspace', 'src'))
  expect(dom.draft()).toBe('&src/')
})

it('Launcher consumes the same configured skill and Agent menu without starting an Agent or losing the original launch draft', async () => {
  const create = vi.spyOn(useAppStore.getState(), 'launchAgent').mockResolvedValue(undefined)
  useLauncherState.setState({ sections: { workspace: { agents: 'expanded', terminal: 'hidden' } } })
  useAppStore.setState({ tabs: { launcher: createWorkbenchTab('launcher', { regionId: 'region', kind: 'launcher', workspaceId: 'workspace' }) }, activeWorkspaceId: 'workspace',
    config: { ...useAppStore.getState().config!, messageToolCompletion: { command: '/', skill: '%', reference: '@', keywords: true } } })
  await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
  await text('left %rev right', 'left %rev'.length)
  await choose(button => button.querySelector('small')?.textContent === 'Original project skill')
  expect(api.ui.listWorkspaceSkills).toHaveBeenCalledWith('workspace', expect.objectContaining({ hostId: 'local', providerId: 'codex', executorId: 'codex' }))
  expect(editor().getText()).toContain('review')
  await text('launch @Review later', 'launch @Review'.length)
  await choose(button => button.textContent?.includes('peer-one') ?? false)
  expect(editor().getJSON().content?.[0]?.content?.some(node => node.type === 'toolReference' && 'attrs' in node && node.attrs?.reference === 'amux://agent/peer-one')).toBe(true)
  expect(create).not.toHaveBeenCalled()
})

it('same Session source replacement retires its open skill menu and late files, while the original editor and draft survive', async () => {
  let oldFiles!: (value: Awaited<ReturnType<typeof api.files.readDirectory>>) => void
  const directory = vi.mocked(api.files.readDirectory)
  directory.mockImplementationOnce(() => new Promise(resolve => { oldFiles = resolve }))
    .mockResolvedValue([{ name: 'current.txt', path: 'current.txt', isDirectory: false, isSymlink: false }])
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('&')
  await wait(() => expect(directory).toHaveBeenCalledTimes(1))
  await dom.click('.composer-tool--mode')
  await act(async () => dom.container.querySelector('[aria-label="Choose a skill"]')!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  await wait(() => expect(document.querySelector('.search-choice[role="dialog"]')?.textContent).toContain('Original project skill'))
  const retainedEditor = editor()
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, workspaces: state.config!.workspaces.map(workspace => ({ ...workspace, path: _historyFixturePath("replacement-project") })) },
    sessions: state.sessions.map(session => session.id === 'agent-1' ? { ...session, workspacePath: _historyFixturePath("replacement-project") } : session) })))
  await wait(() => expect(options().some(option => option.textContent?.includes('current.txt'))).toBe(true))
  expect(document.querySelector('.search-choice[role="dialog"]')).toBeNull()
  await act(async () => oldFiles([{ name: 'obsolete.txt', path: 'obsolete.txt', isDirectory: false, isSymlink: false }]))
  expect(options().some(option => option.textContent?.includes('obsolete.txt'))).toBe(false)
  expect(editor()).toBe(retainedEditor); expect(dom.draft()).toBe('&')
})

it('an open Agent menu reuses identity projection when unrelated streaming tokens change, then updates a real renamed candidate', async () => {
  const project = vi.spyOn(speakerMetadata, 'createConversationSpeakerMetadataReader')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('@Review')
  await wait(() => expect(options()).toHaveLength(2))
  const reads = project.mock.calls.length
  expect(reads).toBeGreaterThan(0)
  for (let revision = 1; revision <= 6; revision++) await act(async () => useAppStore.setState(state => ({ timelines: {
    ...state.timelines, 'peer-two': { agentSessionId: 'peer-two', revision, items: [{ id: 'stream', agentSessionId: 'peer-two', kind: 'assistant_message', status: 'streaming',
      source: 'native-hook', title: 'Reply', createdAt: 1, updatedAt: revision, content: `token ${revision}` }] }
  } })))
  expect(options()).toHaveLength(2)
  expect(project).toHaveBeenCalledTimes(reads)
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, 'peer-two': 'Different role' } })))
  await wait(() => expect(options()).toHaveLength(1))
  expect(project.mock.calls.length).toBeGreaterThan(reads)
})

it('ranks a pinned Agent first and reads its activity and recap before inserting its exact reference', async () => {
  const subject = JSON.stringify(['host', 'local', 'peer-two'])
  const at = Date.now() - 120_000
  useAppStore.setState({ sessions: [composerSession(), composerSession('peer-one'), composerSession('peer-two')],
    pinnedItems: { 'focus:agents:project': ['pinned-only:' + subject] },
    timelines: { 'peer-two': { agentSessionId: 'peer-two', sourceHostId: 'local', revision: 1, items: [
      { id: 'result', agentSessionId: 'peer-two', kind: 'assistant_message', status: 'complete', source: 'native-hook',
        title: 'Reply', createdAt: at, updatedAt: at, content: 'Keyboard navigation is ready for review.' }
    ] } } })
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('left @Review right', 'left @Review'.length)
  await wait(() => expect(options()).toHaveLength(2))
  const top = options()[0]!
  expect(top.textContent).toContain('Keyboard navigation is ready for review.')
  expect(top.querySelector('[aria-label="Pinned"]')).not.toBeNull()
  expect(top.querySelector('time')?.dateTime).toBe(new Date(at).toISOString())
  expect(options()[1]?.querySelector('time')).toBeNull()
  await act(async () => editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })))
  expect(document.activeElement).toBe(top)
  await act(async () => top.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(expandSemanticReferences(dom.draft()!)).toBe('left amux://agent/peer-two right')
  expect(send).not.toHaveBeenCalled()
})

it('keeps colliding Session IDs readable without choosing an unqualified reference for either Host', async () => {
  const peers = ['local', 'remote'].map(hostId => {
    const session = composerSession('peer-' + hostId)
    return { ...session, hostId, control: { ...session.control, hostId, agentSessionId: 'shared-id' } }
  })
  useAppStore.setState({ sessions: [composerSession(), ...peers],
    agentNames: { 'peer-local': 'Review', 'peer-remote': 'Review' }, pinnedItems: {} })
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('Choose @shared-id')
  await wait(() => expect(options()).toHaveLength(2))
  expect(options().every(option => option.disabled && option.textContent?.includes('exact link'))).toBe(true)
  await act(async () => options()[0]!.click())
  expect(dom.draft()).toBe('Choose @shared-id')
  expect(send).not.toHaveBeenCalled()
})

it('refreshes an open Agent reference menu from an exact mounted reading without remapping unrelated members', async () => {
  const at = installFocusDirectorySource()
  const snapshot = Object.values(useAppStore.getState().mountedSpaceObservations)[0]!.snapshot!
  const target = sourceModel.focusSourceMembers(snapshot, undefined).find(row => row.runtimeId === 'worker-runtime' && row.sid === 'same')!
  const key = sourceModel.focusSourceReadingKey(snapshot, target.member, target.runtimeId!)
  const publish = (name: string, recap: string, lastActivityAt: number | null) => useAppStore.setState(state => ({
    focusSourceDirectoryReadings: sourceModel.mergeFocusSourceReadings(state.focusSourceDirectoryReadings, state.mountedSpaceObservations,
      new Map([[snapshot, new Map([[key, { name, recap, lastActivityAt }]])]]))
  }))
  publish('Worker', 'Original reply', null)
  const keys = vi.spyOn(sourceModel, 'focusSourceReadingKey')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('@same')
  await wait(() => expect(options()).toHaveLength(2))
  expect(keys.mock.calls.length).toBeGreaterThan(0)
  keys.mockClear()
  expect(options()[1]?.textContent).toContain('Original reply')
  await act(async () => publish('Review remote', 'Fresh review', at))
  await wait(() => expect(options()[0]?.textContent).toContain('Fresh review'))
  expect(options()[1]?.textContent).toContain('Local task')
  expect(options()[1]?.disabled).toBe(true)
  expect(keys.mock.calls.length).toBe(0)
  await text('@review')
  await wait(() => expect(options()).toHaveLength(1))
  await choose(button => button.textContent?.includes('Review remote') ?? false)
  expect(expandSemanticReferences(dom.draft()!).trim()).toBe('amux://host/remote-worker/agent/same?runtime=worker-runtime')
})

it('keeps the same name distinct, inserts a file at the original caret and leaves directory reads idle for mentions and ordinary prose', async () => {
  const directory = vi.mocked(api.files.readDirectory)
  directory.mockResolvedValue([{ path: 'Review Agent.md', name: 'Review Agent.md', isDirectory: false, isSymlink: false }])
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  for (const value of ['text', 'contact@example.invalid', 'a && b', 'https://host/?a=x&b=y', 'look @Review']) await text(value)
  await wait(() => expect(options()).toHaveLength(2))
  expect(directory).not.toHaveBeenCalled()
  for (const word of ['&R', '&Re', '&Rev', '&Revi']) await text('look ' + word + ' now', 5 + word.length)
  await wait(() => expect(options()).toHaveLength(1))
  await choose(button => button.textContent?.includes('Review Agent.md') ?? false)
  expect(directory).toHaveBeenCalledOnce()
  expect(api.files.list).toHaveBeenCalledOnce()
  expect(api.browser.listTargets).toHaveBeenCalledOnce()
  expect(api.notebooks.readLibrary).toHaveBeenCalledOnce()
  expect(expandSemanticReferences(dom.draft()!)).toBe('look @Review Agent.md now')
  expect(send).not.toHaveBeenCalled()
  await act(async () => editor().commands.undo())
  expect(dom.draft()).toBe('look &Revi now')
})

it.each(['Session', 'Launcher'])('%s opens References even when typing the prefix is disabled and inserts into the retained selection', async surface => {
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  useAppStore.setState({ config: { ...composerConfig, messageToolCompletion: { command: '/', skill: '$', reference: '@', material: null, keywords: true } } })
  if (surface === 'Session') {
    await dom.render(<AgentSessionComposer sessionId="agent-1" />)
    await dom.click('.composer-tool--mode')
  } else {
    useLauncherState.setState({ sections: { workspace: { agents: 'expanded', terminal: 'hidden' } } })
    useAppStore.setState({ tabs: { launcher: createWorkbenchTab('launcher', { regionId: 'region', kind: 'launcher', workspaceId: 'workspace' }) }, activeWorkspaceId: 'workspace' })
    await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
  }
  await text('before &notes after', 13)
  const button = dom.container.querySelector<HTMLButtonElement>('[aria-label="Choose a reference"]')!
  await act(async () => { button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  await wait(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('browser pages'))
  expect(document.querySelector('[role="tooltip"] kbd')).toBeNull()
  expect(api.files.readDirectory).not.toHaveBeenCalled()
  await act(async () => { editor().commands.setTextSelection({ from: 8, to: 14 }) })
  await dom.click('[aria-label="Choose a reference"]')
  const find = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [data-choice]')].find(button => button.textContent?.includes('notes.md'))
  await wait(() => expect(find()).toBeDefined())
  await act(async () => find()!.click())
  await wait(() => expect(editor().getJSON().content?.[0]?.content).toContainEqual(expect.objectContaining({ type: 'toolReference', attrs: expect.objectContaining({ reference: '@notes.md' }) })))
  expect(editor().getText()).toMatch(/^before .* after$/u)
  expect(send).not.toHaveBeenCalled()
})

it('submits only the selected Browser document identity from the original Session, with no URL or title', async () => {
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  const targets = ['first', 'second'].map(id => ({ id, workspaceId: 'workspace', source: 'embedded' as const,
    status: 'ready' as const, title: 'Quarterly plan', url: 'https://example.org/plan?private=query',
    navigationId: 'document-' + id, capabilities: [] }))
  vi.mocked(api.browser.listTargets).mockResolvedValue({ coverage: 'complete', targets })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('check &quarter')
  await choose(button => button.textContent?.includes('second') ?? false)
  const draft = dom.draft()!
  expect(parseComposerDraft(draft)).toContainEqual(expect.objectContaining({
    reference: expect.objectContaining({ kind: 'material', label: 'Quarterly plan' })
  }))
  await dom.click('[data-tool-reference="material"] .composer-file__name')
  await wait(() => expect(document.querySelector('.composer-material-detail')?.textContent).toContain('document-second'))
  expect(document.querySelector('.composer-material-detail')?.textContent).not.toContain('Open file')
  expect(send).not.toHaveBeenCalled()
  expect(dom.draft()).toBe(draft)
  await dom.click('[data-tool-reference="material"] .composer-file__name')
  await act(async () => editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })))
  expect(send).toHaveBeenCalledOnce()
  const body = send.mock.calls[0]![1]
  expect(body).toBe(expandSemanticReferences(draft))
  expect(JSON.parse(body.slice('check Browser '.length))).toMatchObject({
    method: 'browser.targets', params: {}, expected: { browserId: 'second', navigationId: 'document-second' }
  })
  expect(body).not.toMatch(/first|private|example.org|Quarterly/)
})

it('copies the complete folded paste, mention and Browser reference to the original Agent through review and confirmation', async () => {
  const session = composerSession()
  const previous = useLauncherState.getState()
  onTestFinished(() => { useLauncherState.setState(previous, true) })
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  const queue = vi.spyOn(useAppStore.getState(), 'enqueueAgentSteer').mockReturnValue(false)
  vi.mocked(api.browser.listTargets).mockResolvedValue({ coverage: 'complete', targets: [
    { id: 'source', workspaceId: 'workspace', source: 'embedded', status: 'ready', title: 'Quarterly', navigationId: 'nav-2',
      url: 'https://example.org/plan?private=query', capabilities: [] }
  ] })
  vi.spyOn(api.sessions, 'readInputEpoch').mockResolvedValue(null)
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const acknowledgement = deferred<void>()
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(async request => {
    await acknowledgement.promise
    return { executionScope: 'connected-host', diskDurability: 'confirmed',
      schedule: { ...request.target!, loopId: 'copy', revision: 1, status: 'active', creationOperationId: request.operationId,
        futureIntentId: 'future', prompt: request.prompt, nextCheckAt: Date.now() + 300000, intervalMs: 1000, afterMs: 300000 } }
  })
  const { SessionPane } = await import('../src/renderer/src/components/SessionPane')
  await dom.render(<SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} visible
    linkOrigin={{ workspaceId: 'workspace', sessionId: session.id }} />)
  const pasted = 'First line\n\nMiddle line\n@literal\n&literal\nLast line '
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { items: [], getData: () => pasted } })
  await act(async () => editor().view.dom.dispatchEvent(event))
  await act(async () => editor().commands.insertContent('@Review'))
  await choose(button => !!button.textContent?.includes('peer-two'))
  await act(async () => editor().commands.insertContent('&quarter'))
  await choose(button => !!button.textContent?.includes('Quarterly'))
  expect(dom.container.querySelector('.composer-long-paste-toggle')?.getAttribute('aria-expanded')).toBe('false')
  const original = dom.draft()!
  const prompt = expandSemanticReferences(original)
  expect(prompt).toContain(pasted + 'amux://agent/peer-two Browser ')
  expect(prompt).toContain('"browserId":"source","navigationId":"nav-2"')
  expect(prompt).not.toContain('private=query')
  await dom.click('.composer-delivery-action')
  await act(async () => { await vi.dynamicImportSettled() })
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')?.value).toBe(prompt)
  const submit = () => act(async () => document.querySelector<HTMLButtonElement>('.calendar-schedules__form button[type="submit"]')!.click())
  await submit()
  expect(document.querySelector('.automation-review')?.textContent).toContain(prompt)
  expect(create).not.toHaveBeenCalled()
  await submit()
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt, afterMs: 300000, target: {
    hostId: session.hostId, agentSessionId: session.id, providerId: session.providerId, workspacePath: session.workspacePath
  } }))
  const key = 'schedule-create:' + JSON.stringify(agentScheduleTarget(session))
  const schedule = () => useLauncherState.getState().drafts[key]?.schedule
  expect(schedule()?.pending?.params.operationId).toBe(create.mock.calls[0]![0].operationId)
  await act(async () => { acknowledgement.resolve(); await create.mock.results[0]!.value })
  expect(schedule()?.pending).toBeUndefined()
  expect(schedule()?.form).toBeUndefined()
  expect(dom.draft()).toBe(original)
  expect(send).not.toHaveBeenCalled()
  expect(queue).not.toHaveBeenCalled()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close Automation"]')!.click())
  await dom.press('Enter', { metaKey: true })
  expect(send).toHaveBeenCalledExactlyOnceWith(session.id, prompt, expect.any(Function), 'manual', undefined,
    expect.objectContaining({ originalSession: expect.objectContaining({ control: session.control }), inputImages: [] }))
})

it('limits a long file list after filtering and navigates mixed-case folders in the picker without editing the draft', async () => {
  const read = vi.mocked(api.files.readDirectory)
  const directory = 'Project Notes'
  const child = 'Decision.md'
  read.mockResolvedValueOnce([...Array.from({ length: 60 }, (_, i) => ({
    name: i + '.txt', path: i + '.txt', isDirectory: false, isSymlink: false
  })), { name: directory, path: directory, isDirectory: true, isSymlink: false }])
    .mockResolvedValueOnce([{ name: child, path: directory + '/' + child, isDirectory: false, isSymlink: false }])
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('review')
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Choose a reference"]')
  const files = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [aria-label="Files / Folders"] [data-choice]')]
  await wait(() => expect(files()).toHaveLength(30))
  const input = document.querySelector<HTMLInputElement>('[aria-label="Find references"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'pRoJ')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(files()).toHaveLength(1)
  await act(async () => files()[0]!.click())
  await wait(() => expect(files()[0]?.textContent).toContain(child))
  expect(read).toHaveBeenLastCalledWith('workspace', directory)
  expect(input.value).toBe(directory + '/')
  expect(dom.draft()).toBe('review')
  await act(async () => files()[0]!.click())
  await wait(() => expect(expandSemanticReferences(dom.draft()!).trim()).toBe('review @Project Notes/Decision.md'))
})

it('finds nested names without opening every directory and offers the directory itself after navigation', async () => {
  const names = vi.mocked(api.files.list)
  names.mockResolvedValue({ status: 'listed', files: ['src/Nested/Manual.md'], complete: false, partialReason: 'limit', omitted: 'none' })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('&')
  expect(names).not.toHaveBeenCalled()
  await text('&Ma')
  await text('&manual')
  await wait(() => expect(document.body.textContent).toContain('Partial search'))
  await choose(button => button.textContent?.includes('Manual.md') ?? false)
  expect(names).toHaveBeenCalledOnce()
  expect(api.files.readDirectory).toHaveBeenCalledOnce()
  expect(expandSemanticReferences(dom.draft()!).trim()).toBe('@src/Nested/Manual.md')
  await text('&src/')
  await choose(button => button.textContent?.includes('Reference this folder') ?? false)
  expect(expandSemanticReferences(dom.draft()!).trim()).toBe('@src')
})


function slowNote() {
  const workspace = composerConfig.workspaces[0]!
  const resource = { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path, path: 'today.recall.md' }
  const state = emptyNotebookState()
  const libraryId = 'work', noteId = 'today'
  state.pages[noteId] = { noteId, resource, title: 'Plan', notebookId: 'book', parentNoteId: null, createdAt: 1, updatedAt: 1, sources: [], topics: [] }
  vi.mocked(api.notebooks.readLibrary).mockResolvedValue({ libraryId, state })
  const result = { libraryId, resource, noteId, status: 'read' as const, revision: 'original', actualNoteId: noteId, content: 'private', blockIds: [] }
  let finish!: () => void
  const pending = new Promise<typeof result>(resolve => { finish = () => resolve(result) })
  const read = vi.spyOn(api.notebooks, 'content').mockReturnValue(pending)
  return { finish, read }
}

async function confirmKey(key: string, modifiers: KeyboardEventInit = {}) {
  await act(async () => {
    editor().view.dom.focus()
    editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, ...modifiers, bubbles: true, cancelable: true }))
  })
}
async function pickMaterial(name: string) {
  await dom.click('[aria-label="Choose a reference"]')
  const choice = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [data-choice]')].find(button => button.textContent?.includes(name))
  await wait(() => expect(choice()).toBeDefined())
  await act(async () => choice()!.click())
}

it.each(['prefix', 'picker', 'failed'])('waits for the chosen reference before copying a schedule via %s', async via => {
  const note = slowNote()
  if (via === 'failed') note.read.mockRejectedValueOnce(new Error('Original note offline'))
  const list = vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const create = vi.spyOn(api.schedule, 'create')
  const send = vi.spyOn(useAppStore.getState(), 'send')
  const queue = vi.spyOn(useAppStore.getState(), 'enqueueAgentSteer')
  await dom.render(<AgentSessionComposer sessionId="agent-1" renderDraftAction={renderScheduleCopy} />)
  const schedule = () => dom.container.querySelector<HTMLButtonElement>('.composer-delivery-action')!
  const message = () => document.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')
  const original = via === 'prefix' ? 'review &Plan' : 'inspect'
  await text(original)
  expect(schedule().disabled).toBe(false)
  if (via === 'prefix') await choose(button => !!button.textContent?.includes('Plan'))
  else { await dom.click('.composer-tool--mode'); await pickMaterial('Plan') }
  expect(note.read).toHaveBeenCalledOnce()
  await wait(() => expect(document.body.textContent).toContain(via === 'failed' ? 'Original note offline' : 'Preparing reference'))
  await act(async () => { schedule().click(); await vi.dynamicImportSettled() })
  expect(message()).toBeNull()
  expect(schedule().disabled).toBe(true)
  expect(list).not.toHaveBeenCalled()
  expect(dom.draft()).toBe(original)
  if (via === 'failed') await confirmKey('Escape')
  else await act(async () => note.finish())
  await wait(() => expect(schedule().disabled).toBe(false))
  expect(message()).toBeNull()
  const resolved = expandSemanticReferences(dom.draft()!)
  if (via === 'failed') expect(resolved).toBe(original)
  else {
    expect(resolved).toContain('amux://recall/today?library=work')
    expect(resolved).toContain('"revision":"original"')
  }
  await act(async () => { schedule().click(); await vi.dynamicImportSettled() })
  expect(message()?.value).toBe(resolved)
  expect(create).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(queue).not.toHaveBeenCalled()
})

it('keeps a second editor from handing off the draft while the selected reference resolves', async () => {
  const note = slowNote()
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  await dom.render(<>
    <AgentSessionComposer sessionId="agent-1" />
    <section aria-label="Peer"><AgentSessionComposer sessionId="agent-1" renderDraftAction={renderScheduleCopy} /></section>
  </>)
  await text('Review &Plan')
  await choose(button => !!button.textContent?.includes('Plan'))
  await wait(() => expect(document.body.textContent).toContain('Preparing reference'))
  const peer = dom.container.querySelector('[aria-label="Peer"]')!
  const clock = peer.querySelector<HTMLButtonElement>('.composer-delivery-action')!
  const submit = peer.querySelector<HTMLButtonElement>('.composer-send:not(.composer-send--working)')!
  await act(async () => submit.click())
  expect(send).not.toHaveBeenCalled()
  expect(clock.disabled).toBe(true)
  await act(async () => note.finish())
  await wait(() => expect(clock.disabled).toBe(false))
  expect(send).not.toHaveBeenCalled()
  await act(async () => submit.click())
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]![1]).toContain('amux://recall/today?library=work')
})

it.each(['prefix', 'picker'])('does not hand off the draft before a chosen Recall resolves via %s', async via => {
  const note = slowNote()
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(true)
  const queue = vi.spyOn(useAppStore.getState(), 'enqueueAgentSteer')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const original = via === 'prefix' ? 'review &Plan' : 'inspect'
  await text(original)
  if (via === 'prefix') await choose(button => !!button.textContent?.includes('Plan'))
  else { await dom.click('.composer-tool--mode'); await pickMaterial('Plan') }
  expect(note.read).toHaveBeenCalledOnce()
  const submit = () => dom.container.querySelector<HTMLButtonElement>('.composer-send:not(.composer-send--options)')!
  await confirmKey('Enter')
  await confirmKey('Enter', { ctrlKey: true })
  await confirmKey('Enter', { metaKey: true })
  await act(async () => submit().click())
  expect(send).not.toHaveBeenCalled()
  expect(queue).not.toHaveBeenCalled()
  expect(dom.draft()).toBe(original)
  expect(submit().disabled).toBe(true)
  await act(async () => note.finish())
  await wait(() => expect(submit().disabled).toBe(false))
  const resolved = expandSemanticReferences(dom.draft()!)
  expect(resolved).toContain((via === 'prefix' ? 'review' : 'inspect') + ' amux://recall/today?library=work')
  expect(resolved).not.toContain('private')
  expect(send).not.toHaveBeenCalled()
  await act(async () => submit().click())
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]![1]).toBe(resolved)
})

it('lets the author cancel a slow picker, submit the original text, and ignore its late result', async () => {
  const note = slowNote()
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(true)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await text('cancelled')
  await pickMaterial('Plan')
  await wait(() => expect(document.body.textContent).toContain('Preparing reference'))
  await confirmKey('Escape')
  await confirmKey('Enter', { ctrlKey: true })
  expect(send.mock.calls.map(call => call[1])).toEqual(['cancelled'])
  await text('next')
  await act(async () => note.finish())
  expect(dom.draft()).toBe('next')
})

async function launcherWithPendingNote() {
  const note = slowNote()
  const launch = vi.spyOn(useAppStore.getState(), 'launchAgent').mockResolvedValue(undefined)
  useLauncherState.setState({ sections: { workspace: { agents: 'expanded', terminal: 'hidden' } } })
  useAppStore.setState({ tabs: { launcher: createWorkbenchTab('launcher', { regionId: 'region', kind: 'launcher', workspaceId: 'workspace' }) }, activeWorkspaceId: 'workspace' })
  await dom.render(<NewTabSurface tabGroupId="group" tabId="launcher" regionId="region" />)
  const button = () => dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')!
  await text('inspect')
  await wait(() => expect(button().disabled).toBe(false))
  await pickMaterial('Plan')
  return { button, launch, note }
}

it('allows ordinary Launcher newlines to retire a pending choice without a late insertion', async () => {
  const { launch, note } = await launcherWithPendingNote()
  await confirmKey('Enter', { code: 'Enter', keyCode: 13 })
  await act(async () => note.finish())
  expect(editor().getText({ blockSeparator: '\n' })).toBe('inspect\n')
  expect(launch).not.toHaveBeenCalled()
})

it('holds Launcher until a selected material resolves, including modified Enter, without starting it later', async () => {
  const { button, launch, note } = await launcherWithPendingNote()
  expect(note.read).toHaveBeenCalledOnce()
  expect(button().disabled).toBe(true)
  await confirmKey('Enter', { ctrlKey: true })
  await confirmKey('Enter', { metaKey: true })
  await act(async () => button().click())
  expect(launch).not.toHaveBeenCalled()
  await act(async () => note.finish())
  await wait(() => expect(button().disabled).toBe(false))
  expect(editor().getJSON().content?.[0]?.content).toContainEqual(expect.objectContaining({ type: 'toolReference', attrs: expect.objectContaining({ kind: 'material' }) }))
  await confirmKey('Enter', { ctrlKey: true, repeat: true })
  await confirmKey('Enter', { metaKey: true, repeat: true })
  expect(launch).not.toHaveBeenCalled()
  await confirmKey('Enter', { metaKey: isMacPlatform(), ctrlKey: !isMacPlatform() })
  await wait(() => expect(launch).toHaveBeenCalledOnce())
  expect(launch.mock.calls[0]![1]).toContain('inspect amux://recall/today?library=work')
})

it.each(['prefix', 'picker'])('reuses one separator and preserves authored spaces and Undo via %s', async via => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const before = via === 'prefix' ? 'before &not' : 'before '
  const original = before + '  after'
  await text(original, before.length)
  if (via === 'prefix') await choose(button => !!button.textContent?.includes('notes.md'))
  else { await dom.click('.composer-tool--mode'); await pickMaterial('notes.md') }
  expect(expandSemanticReferences(dom.draft()!)).toBe('before @notes.md  after')
  await act(async () => editor().commands.insertContent('more'))
  expect(expandSemanticReferences(dom.draft()!)).toBe('before @notes.md more after')
  await act(async () => { editor().commands.undo(); editor().commands.undo() })
  expect(dom.draft()).toBe(original)
})

it('holds the working Agent queue during resolution and enqueues only on a fresh Enter', async () => {
  const note = slowNote()
  useAppStore.setState({ sessions: [{ ...composerSession(), status: { state: 'working', source: 'native-hook', observedAt: 1 } }] })
  const queue = vi.spyOn(useAppStore.getState(), 'enqueueAgentSteer').mockReturnValue(true)
  vi.spyOn(useAppStore.getState(), 'flushAgentSteerQueue').mockResolvedValue(undefined)
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(true)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await text('queue')
  await pickMaterial('Plan')
  await confirmKey('Enter')
  await confirmKey('Enter', { ctrlKey: true })
  expect(dom.draft()).toBe('queue')
  await act(async () => note.finish())
  const resolved = expandSemanticReferences(dom.draft()!)
  expect(resolved).toContain('queue amux://recall/today?library=work')
  expect(queue).not.toHaveBeenCalled()
  await confirmKey('Enter')
  expect(queue.mock.calls.map(call => call[1])).toEqual([resolved])
  expect(send).not.toHaveBeenCalled()
})

it('explains a failed picker lookup and requires an edit, retry or explicit dismissal before sending', async () => {
  const note = slowNote()
  note.read.mockRejectedValueOnce(new Error('Original note offline'))
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(true)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await text('recover')
  await pickMaterial('Plan')
  await wait(() => expect(document.body.textContent).toContain('Original note offline'))
  await confirmKey('Enter', { metaKey: true })
  expect(send).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('recover')
  await confirmKey('Escape')
  await confirmKey('Enter')
  expect(send.mock.calls.map(call => call[1])).toEqual(['recover'])
})

function referenceFilter(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Reference type"] [aria-pressed]')]
    .find(item => item.textContent === label)
  expect(button, label).toBeDefined()
  return button!
}

it.each(['prefix', 'picker'])('filters by reference type and pages through original matches without editing or rereading via %s', async via => {
  const rows = Array.from({ length: 65 }, (_, i) => ({ name: 'Plan-' + i, path: 'Plan-' + i, isDirectory: false, isSymlink: false }))
  vi.mocked(api.files.readDirectory).mockResolvedValue(rows)
  const note = slowNote()
  const send = vi.spyOn(useAppStore.getState(), 'send')
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  const before = via === 'prefix' ? 'find &Plan' : 'find '
  const draft = before + ' here'
  await text(draft, before.length)
  const choices = () => via === 'prefix' ? options() : [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [data-choice]')]
  if (via === 'picker') {
    await dom.click('.composer-tool--mode')
    await dom.click('[aria-label="Choose a reference"]')
    const field = document.querySelector<HTMLInputElement>('[aria-label="Find references"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Plan')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  await wait(() => expect(choices().length).toBeGreaterThan(30))
  expect(referenceFilter('All').getAttribute('aria-pressed')).toBe('true')
  await act(async () => referenceFilter('Recall').click())
  expect(choices()).toHaveLength(1)
  expect(choices()[0]?.textContent).toContain('today.recall.md')
  await act(async () => referenceFilter('Browser').click())
  expect(choices()).toHaveLength(0)
  expect(document.body.textContent).toContain('No matching browser pages')
  await act(async () => referenceFilter('Files').click())
  const page = async (name: string) => act(async () => document.querySelector<HTMLButtonElement>('[aria-label="' + name + ' references"]')!.click())
  expect(choices()).toHaveLength(30)
  await page('Next')
  expect(choices()[0]!.textContent).toContain('Plan-30')
  const next = document.querySelector<HTMLButtonElement>('[aria-label="Next references"]')!
  await act(async () => next.focus())
  await page('Next')
  expect(document.activeElement).toBe(next)
  expect(next.getAttribute('aria-disabled')).toBe('true')
  await page('Next')
  expect(choices()).toHaveLength(5)
  await page('Previous')
  expect(api.files.readDirectory).toHaveBeenCalledOnce()
  expect(api.notebooks.readLibrary).toHaveBeenCalledOnce()
  expect(api.browser.listTargets).toHaveBeenCalledOnce()
  expect(note.read).not.toHaveBeenCalled()
  expect(dom.draft()).toBe(draft)
  await act(async () => choices()[1]!.click())
  expect(expandSemanticReferences(dom.draft()!)).toBe('find @Plan-31 here')
  expect(send).not.toHaveBeenCalled()
  await act(async () => editor().commands.undo())
  expect(dom.draft()).toBe(draft)
})

it('starts each new material query on its first page and retires the filter when the menu is closed', async () => {
  vi.mocked(api.files.readDirectory).mockResolvedValue(Array.from({ length: 61 }, (_, i) => ({
    name: 'doc-' + i, path: 'doc-' + i, isDirectory: false, isSymlink: false
  })))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('&doc')
  await wait(() => expect(options()).toHaveLength(30))
  await act(async () => referenceFilter('Files').click())
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Next references"]')!.click())
  await text('&doc-60')
  await wait(() => expect(options()).toHaveLength(1))
  expect(referenceFilter('Files').getAttribute('aria-pressed')).toBe('true')
  await confirmKey('Escape')
  await text('ordinary draft')
  expect(document.querySelector('[aria-label="Reference type"]')).toBeNull()
  await text('&doc')
  await wait(() => expect(referenceFilter('All').getAttribute('aria-pressed')).toBe('true'))
})

it('retains a visible Browser preview while narrowing a query, without traversing files for a site path', async () => {
  previewVisibility()
  onTestFinished(() => { vi.unstubAllGlobals() })
  const read = vi.spyOn(api.browser, 'getRecoveryPreview').mockResolvedValue({ status: 'missing' })
  vi.mocked(api.browser.listTargets).mockResolvedValue({ coverage: 'complete', targets: [{
    id: 'tab-a', workspaceId: 'workspace', source: 'embedded', status: 'ready', mode: 'normal', profile: { id: 'work', label: 'Work' },
    title: 'Brief/design', url: 'https://example.org/brief', navigationId: 'nav', capabilities: []
  }] })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('&')
  await wait(() => expect(read).toHaveBeenCalledOnce())
  await act(async () => referenceFilter('Browser').click())
  for (const value of ['&b', '&br', '&bri', '&brief/d']) await text(value)
  expect(options()).toHaveLength(1)
  expect(read).toHaveBeenCalledOnce()
  expect(api.files.readDirectory).toHaveBeenCalledOnce()
  expect(api.files.list).not.toHaveBeenCalled()
  await act(async () => referenceFilter('Files').click())
  expect(api.files.readDirectory).toHaveBeenLastCalledWith('workspace', 'brief')
})

it('reaches type controls from empty results and the first row and returns to the matching choice by keyboard', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('&notes')
  await wait(() => expect(options()).toHaveLength(1))
  await act(async () => referenceFilter('Browser').click())
  await confirmKey('ArrowUp')
  expect(document.activeElement).toBe(referenceFilter('Browser'))
  const key = async (key: string) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, keyCode: 229 })) })
  expect(document.activeElement).toBe(referenceFilter('Browser'))
  await key('ArrowLeft')
  expect(referenceFilter('Files').getAttribute('aria-pressed')).toBe('true')
  await key('ArrowDown')
  expect(document.activeElement).toBe(options()[0])
  await key('ArrowUp')
  expect(document.activeElement).toBe(referenceFilter('Files'))
  expect(dom.draft()).toBe('&notes')
  await key('ArrowDown')
  await key('Enter')
  expect(expandSemanticReferences(dom.draft()!).trim()).toBe('@notes.md')
})

it('returns to the available matches when another window removes the last note on this page', async () => {
  const workspace = composerConfig.workspaces[0]!
  const state = emptyNotebookState()
  for (let i = 0; i < 31; i++) {
    const noteId = 'note-' + i
    const resource = { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path, path: noteId + '.recall.md' }
    state.pages[noteId] = { noteId, resource, title: 'Sheet ' + i, notebookId: 'book', parentNoteId: null, createdAt: 1, updatedAt: i + 1, sources: [], topics: [] }
  }
  vi.mocked(api.notebooks.readLibrary).mockResolvedValue({ libraryId: 'work', state })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('&Sheet')
  await wait(() => expect(options()).toHaveLength(30))
  await act(async () => referenceFilter('Recall').click())
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Next references"]')!.click())
  expect(options()).toHaveLength(1)
  expect(options()[0]!.textContent).toContain('Sheet 0')
  delete state.pages['note-0']
  await act(async () => { vi.mocked(api.notebooks.onChange).mock.calls.at(-1)![0]({ state }) })
  await wait(() => expect(options()).toHaveLength(30))
  expect(document.querySelector('[aria-label="Next references"]')).toBeNull()
  expect(referenceFilter('Recall').getAttribute('aria-pressed')).toBe('true')
  expect(dom.draft()).toBe('&Sheet')
})

it('navigates rendered rows in the References picker without moving the editor caret', async () => {
  const rows = Array.from({ length: 4 }, (_, i) => ({ name: 'Doc-' + i, path: 'Doc-' + i, isDirectory: false, isSymlink: false }))
  vi.mocked(api.files.readDirectory).mockResolvedValue(rows)
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await text('left right', 5)
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Choose a reference"]')
  await act(async () => referenceFilter('Files').click())
  const field = document.querySelector<HTMLInputElement>('[aria-label="Find references"]')!
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [data-choice]')]
  expect(buttons).toHaveLength(4)
  buttons.forEach((button, i) => {
    const x = i % 2 * 220, y = Math.floor(i / 2) * 34
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ x, y, width: 220, height: 34, left: x, top: y, right: x + 220, bottom: y + 34, toJSON() {} })
    Object.defineProperty(button, 'scrollIntoView', { value: vi.fn() })
  })
  const key = async (key: string) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  field.focus()
  await key('ArrowRight')
  expect(document.activeElement).toBe(field)
  await key('ArrowDown')
  expect(document.activeElement).toBe(buttons[0])
  await key('ArrowRight')
  expect(document.activeElement).toBe(buttons[1])
  await key('ArrowDown')
  expect(document.activeElement).toBe(buttons[3])
  await key('Enter')
  expect(expandSemanticReferences(dom.draft()!)).toBe('left @Doc-3 right')
})

it('explains References on hover without reading sources and follows changes to the draft prefix', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await text('keep editing')
  const button = dom.container.querySelector<HTMLButtonElement>('[aria-label="Choose a reference"]')!
  const hint = () => document.getElementById(button.getAttribute('aria-describedby') ?? '')
  const focus = document.activeElement
  await act(async () => { button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  await wait(() => expect(hint()?.querySelector('kbd')?.textContent).toBe('&'))
  expect(hint()?.textContent).toContain('browser pages')
  expect(button.hasAttribute('title')).toBe(false)
  expect(document.activeElement).toBe(focus)
  expect(api.browser.listTargets).not.toHaveBeenCalled()
  expect(api.files.readDirectory).not.toHaveBeenCalled()
  expect(api.notebooks.readLibrary).not.toHaveBeenCalled()
  const changePrefix = (material: string | null) => act(async () => {
    useAppStore.setState({ config: { ...useAppStore.getState().config!, messageToolCompletion: {
      command: '/', skill: '$', reference: '@', material, keywords: true
    } } })
  })
  await changePrefix('%%')
  expect(hint()?.querySelector('kbd')?.textContent).toBe('%%')
  await changePrefix(null)
  expect(hint()?.querySelector('kbd')).toBeNull()
  expect(hint()?.textContent).toContain('browser pages')
  await act(async () => button.click())
  await wait(() => expect(document.querySelector('[aria-label="Find references"]')).not.toBeNull())
  expect(hint()).toBeNull()
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
  expect(dom.draft()).toBe('keep editing')
})

it.each([['skill', '%'], ['command', '!']])('explains the configured %s prefix inside its hover preview', async (kind, prefix) => {
  useAppStore.setState({ config: { ...useAppStore.getState().config!, messageToolCompletion: {
    command: '!', skill: '%', reference: '@', material: '&', keywords: true
  } } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  const button = dom.container.querySelector<HTMLButtonElement>('[aria-label="Choose a ' + kind + '"]')!
  await act(async () => {
    button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
    button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
  const panel = () => document.querySelector('.search-choice[role="dialog"]')
  await wait(() => expect(panel()?.querySelector('kbd')?.textContent).toBe(prefix))
  expect(panel()?.textContent).toContain('draft')
  expect(button.hasAttribute('title')).toBe(false)
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
})

it('keeps one active search when the pointer crosses adjacent tool buttons', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Choose a skill"]')
  const search = document.querySelector<HTMLInputElement>('[aria-label="Find skills"]')!
  await act(async () => search.focus())
  for (const name of ['reference', 'command']) {
    const button = dom.container.querySelector<HTMLButtonElement>('[aria-label="Choose a ' + name + '"]')!
    await act(async () => {
      button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
      button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 360))
    })
    expect(document.querySelectorAll('.composer-picker-help')).toHaveLength(1)
    expect(document.activeElement).toBe(search)
  }
})

it('keeps a hover preview reachable across a tall draft, then closes it when the pointer leaves', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await dom.click('.composer-tool--mode')
  const button = dom.container.querySelector<HTMLButtonElement>('[aria-label="Choose a command"]')!
  const preview = () => document.querySelector<HTMLElement>('.search-choice[role="dialog"]')
  const point = (node: EventTarget, type: string, y: number) => act(async () => {
    node.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse', bubbles: true, clientX: 45, clientY: y }))
  })
  await point(button, 'pointerover', 400)
  await wait(() => expect(preview()).not.toBeNull())
  const rect = (y: number, height: number) => ({ x: 20, y, left: 20, right: 240, width: 220, top: y, bottom: y + height, height, toJSON() {} })
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(rect(400, 22))
  vi.spyOn(preview()!, 'getBoundingClientRect').mockReturnValue(rect(50, 100))
  await point(button, 'pointerout', 399)
  for (const y of [350, 280, 200]) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 85)) })
    await point(document, 'pointermove', y)
  }
  expect(preview()).not.toBeNull()
  await point(preview()!, 'pointerover', 140)
  await point(preview()!, 'pointerout', 45)
  await wait(() => expect(preview()).toBeNull())
})
