import { fixturePath as _hygiene_fixturePath } from "../../lib/fixture-values.mjs"
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { createWorkspaceLayout } from '@agentmux/layout'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import { WorkspaceSidebar } from '../../../src/renderer/src/components/WorkspaceSidebar'
import { SidebarToggleChrome } from '../../../src/renderer/src/components/TopRowChrome'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import '../../../src/renderer/src/styles/index.css'

mountThemeRuntime(window, { appAppearance: 'dark' })
window.spaceTreeTheme = appearance => updateThemeSelection({ appAppearance: appearance })

const config = await api.config.get()
const retained = JSON.parse(localStorage.getItem('space-tree-durable') ?? 'null')
const { sessions: previewSessions } = await api.sessions.snapshot()
const baseSession = previewSessions[0]
if (!baseSession) throw new Error('A nonempty preview Session is required')
const sessions = Array.from({ length: 13 }, (_, index) => ({
  ...baseSession, id: `tree-agent-${index}`, hostId: 'local', workspacePath: index === 0 ? _hygiene_fixturePath("standalone") : _hygiene_fixturePath("work/alpha"),
  control: { ...baseSession.control, agentSessionId: `tree-agent-${index}`, run: { runId: `tree-run-${index}` } },
  status: { ...baseSession.status, state: index < 2 ? 'working' : index === 2 ? 'waiting' : index === 3 ? 'error' : 'running' }
}))
sessions.push(...Array.from({ length: 16 }, (_, index) => ({
  ...baseSession, id: `topic-agent-${index}`, hostId: 'local', workspacePath: _hygiene_fixturePath("topics/topic--view--0"),
  control: { ...baseSession.control, agentSessionId: `topic-agent-${index}`, run: { runId: `topic-run-${index}` } },
  status: { ...baseSession.status, state: index < 12 ? 'waiting' : index < 15 ? 'error' : 'working' }
})), { ...baseSession, id: 'mote-agent', hostId: 'local', workspacePath: _hygiene_fixturePath("topics/topic--launcher--leader"),
  control: { ...baseSession.control, agentSessionId: 'mote-agent', run: { runId: 'mote-run' } },
  status: { ...baseSession.status, state: 'working' } })
const tab = createWorkbenchTab('retained-tab', { regionId: 'retained-region', kind: 'agent',
  phase: 'attached', workspaceId: 'standalone', sessionId: sessions[0].id })
const tabs = { [tab.id]: tab }
const layouts = { standalone: createWorkspaceLayout('main', [tab.id]) }
const folder = (id, name, path) => ({ id, name, path, hostId: 'local', kind: 'folder' })
const topics = [
  'Release planning and decisions',
  'Harness knowledge archive',
  'A deliberately long Topic title to check narrow navigation',
  ...Array.from({ length: 10 }, (_, index) => `Topic ${index + 4}`)
].map((title, index) => ({ id: `view:${index}`, title, summary: 'Shared knowledge',
  collaborators: [], directoryPath: `topic--view--${index}`, topicPath: `topic--view--${index}/topic.md` }))
const secondMote = { id: 'launcher:review', title: 'Release coordinator', summary: 'Durable role', collaborators: [],
  directoryPath: 'topic--launcher--review', topicPath: 'topic--launcher--review/topic.md', soul: { content: '# Review role', path: 'topic--launcher--review/SOUL.md' } }
api.scratch.listTopics = async () => [...topics, secondMote]
const automaticAsset = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="#586a62" d="M2 2h12v12H2z"/></svg>')
api.spaceObjects.appearance = async () => ({ local: true, icon: null })
api.workspaces.appearance = async id => ({ kind: id === 'alpha' ? 'repository' : 'directory', icon: id === 'alpha' ? automaticAsset : null })
api.config.save = async updated => { useAppStore.setState({ config: updated }); return updated }
window.spaceTreeOpenCalls = []
const topicCategory = { categoryId: '00000000-0000-4000-8000-000000000099', hostId: 'local',
  directoryPath: _hygiene_fixturePath('topics/category/knowledge'),
  spaceId: JSON.stringify(['local', _hygiene_fixturePath('topics/category/knowledge')]),
  title: 'Knowledge', revision: 'fixture-category-1' }
const topicBindings = Object.fromEntries(topics.map(topic => {
  const spaceId = JSON.stringify(['local', _hygiene_fixturePath('topics/' + topic.directoryPath)])
  return [JSON.stringify([spaceId, 'home']), { spaceId, workspaceId: SCRATCH_WORKSPACE_ID, topicId: topic.id,
    contentKind: 'topic', relations: { [topicCategory.spaceId]: true } }]
}))
useAppStore.setState({
  topicCategories: [topicCategory],
  spaceZoneBindings: topicBindings,
  config: { ...config, workspaces: [
    folder(SCRATCH_WORKSPACE_ID, 'Topics', _hygiene_fixturePath("topics")),
    folder('standalone', 'Personal notes', _hygiene_fixturePath("standalone")),
    { ...folder('alpha', 'Alpha', _hygiene_fixturePath("work/alpha")), branch: 'main' },
    { id: 'alpha-review', name: 'Alpha review', path: _hygiene_fixturePath("worktrees/alpha-review"), repoPath: _hygiene_fixturePath("work/alpha"), hostId: 'local', kind: 'worktree', branch: 'review/long-branch-name' },
    { ...folder('core', 'Core', _hygiene_fixturePath("work/alpha/packages/core")), branch: 'nested-current' },
    folder('beta', 'Beta', _hygiene_fixturePath("work/beta"))
  ] },
  sessions, layouts, tabs, activeWorkspaceId: 'standalone',
  collapsedProjectGroups: {}, pinnedItems: { [SCRATCH_WORKSPACE_ID]: ['view:0'],
    [JSON.stringify(['local', _hygiene_fixturePath("work/alpha")])]: ['main', 'review/long-branch-name'],
    [JSON.stringify(['local', _hygiene_fixturePath("work/alpha/packages/core")])]: ['nested-current'] }, scratchTopicOrder: [], workspaceFileRevisions: {},
  ...(retained ?? {}),
  createScratchTopic: async preset => { window.spaceTreeOpenCalls.push({ kind: preset ?? 'topic' }) },
  openProjectFolder: async () => { window.spaceTreeOpenCalls.push({ kind: 'open-folder' }) },
  selectWorkspace: async id => { window.spaceTreeOpenCalls.push({ kind: 'folder', id }) },
  openScratchTopic: async (id, workspaceId) => { window.spaceTreeOpenCalls.push({ kind: 'topic', id, workspaceId }) }
})
window.spaceTreeBaseline = retained
  ? { sessions: retained.sessions, tabs: retained.tabs, layouts: retained.layouts, pinnedItems: retained.pinnedItems }
  : { sessions, tabs, layouts, pinnedItems: {
      [SCRATCH_WORKSPACE_ID]: ['view:0'],
      [JSON.stringify(['local', _hygiene_fixturePath("work/alpha")])]: ['main', 'review/long-branch-name'],
      [JSON.stringify(['local', _hygiene_fixturePath("work/alpha/packages/core")])]: ['nested-current']
    } }
window.spaceTreePersist = () => {
  const { config, sessions, tabs, layouts, activeWorkspaceId, collapsedProjectGroups, pinnedItems, scratchTopicOrder } = useAppStore.getState()
  const durable = { config, sessions, tabs, layouts, activeWorkspaceId, collapsedProjectGroups, pinnedItems, scratchTopicOrder }
  localStorage.setItem('space-tree-durable', JSON.stringify(durable))
  return durable
}
window.spaceTreeRetained = retained

window.spaceTreeDisclosure = () => useAppStore.getState().collapsedProjectGroups
const rect = node => {
  if (!node) return null
  const { x, y, width, height, right, bottom } = node.getBoundingClientRect()
  return { x, y, width, height, right, bottom }
}
window.spaceTreeGeometry = () => {
  const row = selector => {
    const node = document.querySelector(selector)
    const icon = node?.querySelector('.project-rail-row__icon')
      ?? node?.closest('.project-rail-row-shell, .space-section-heading')?.querySelector('.space-disclosure__type, .project-rail-row__icon')
    const title = node?.querySelector('.project-rail-row__identity, .project-rail-group__label, strong')
    return node && { box: rect(node), icon: rect(icon),
      title: rect(title), titleVisible: Boolean(title?.textContent.trim() &&
        title.checkVisibility({ opacityProperty: true, visibilityProperty: true })),
      glyph: rect(icon?.querySelector('svg, img') ?? icon?.querySelector('span')),
      activity: rect(node.closest('.project-rail-entry')?.querySelector('.project-activity')), text: node.textContent, label: node.getAttribute('aria-label') }
  }
  const scroll = document.querySelector('.space-tree')
  const rail = document.querySelector('.project-rail')
  const style = getComputedStyle(rail)
  const collaborators = document.querySelector('.space-motes-section [data-mote-directory-view="collaborators"]')
  const focus = document.activeElement
  return {
    width: innerWidth, height: innerHeight,
    rail: rect(rail), indent: parseFloat(style.getPropertyValue('--rail-indent')),
    rowMin: parseFloat(style.getPropertyValue('--rail-row-min')),
    mote: row('.space-mote-row'), topics: row('[aria-label="All Topics overview"]'),
    category: row('[data-space-nav][data-project-entry-space]'), pinnedTopic: row('[data-space-pin-owner="__scratch__"]'),
    standalone: row('[data-workspace-id="standalone"]'), alpha: row('[data-workspace-id="alpha"]'),
    core: row('[data-workspace-id="core"]'), beta: row('[data-workspace-id="beta"]'),
    group: row('.project-rail-group__header'),
    sections: { motes:row('.space-motes-heading .space-section-label'), topics:row('.space-topics-heading .space-section-label'),
      folders:row('[data-folder-host="local"] > .space-section-heading > .space-section-label') },
    moteAvatarSize: collaborators && parseFloat(getComputedStyle(collaborators).getPropertyValue('--mote-directory-avatar-size')),
    moteMore: rect(collaborators?.querySelector('.mote-directory-more')),
    moteNames: [...document.querySelectorAll('.space-mote-row strong')].map(name => ({
      size: parseFloat(getComputedStyle(name).fontSize), box: rect(name), tile: rect(name.closest('.space-mote-row')),
      avatar: rect(name.closest('.space-mote-row').querySelector('.project-rail-row__icon'))
    })),
    header: rect(document.querySelector('.project-rail-titlebar')),
    scroll: scroll && { box: rect(scroll), scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight,
      scrollTop: scroll.scrollTop, scrollWidth: scroll.scrollWidth, clientWidth: scroll.clientWidth },
    topicCount: document.querySelectorAll('.space-topic-row').length,
    allTopicsCount: Number(document.querySelector('.space-topics-heading .space-section-label small')?.textContent ?? 0),
    topicExpanded: document.querySelector('[data-space-nav="space:topics"]')?.dataset.spaceExpanded,
    focus: { label: focus?.getAttribute('aria-label'), visible: focus?.matches(':focus-visible'),
      outline: focus && getComputedStyle(focus).outlineStyle },
    activity: [...document.querySelectorAll('.project-activity')].map(node => ({ box: rect(node), label: node.getAttribute('aria-label') })),
    original: { sessions: useAppStore.getState().sessions, tabs: useAppStore.getState().tabs,
      layouts: useAppStore.getState().layouts, pinnedItems: useAppStore.getState().pinnedItems }
  }
}
window.spaceTreeIdentityFacts = () => {
  const reference=document.createElement('span')
  reference.style.cssText='color:var(--text-3);background-color:var(--surface-2)'
  document.body.append(reference)
  const referenceStyle=getComputedStyle(reference)
  const theme={text3:referenceStyle.color,surface2:referenceStyle.backgroundColor}
  reference.remove()
  return { theme,
  sprite: (() => {
    const node = document.querySelector('[data-semantic-icon-sprite]')
    return node ? { symbols: node.querySelectorAll('symbol').length, visible: getComputedStyle(node).display !== 'none' } : null
  })(),
  semanticIcons: [...document.querySelectorAll('.space-tree svg[data-semantic-icon]')].map(node => ({
    box: rect(node), name: node.getAttribute('data-semantic-icon'),
    href: node.querySelector('use')?.getAttribute('href') ?? null,
    visible: getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden' &&
      getComputedStyle(node).opacity !== '0' && Boolean(rect(node)?.width && rect(node)?.height)
  })),
  icons: [...document.querySelectorAll('.space-tree [data-space-icon-source]')].map(node => ({
    box:rect(node), source:node.dataset.spaceIconSource, monogram:node.hasAttribute('data-monogram'),
    glyph:node.querySelector('svg')?.getAttribute('class') ?? null, image:node.querySelector('img')?.getAttribute('src') ?? null,
    color:getComputedStyle(node).color, background:getComputedStyle(node).backgroundColor,
    hue:getComputedStyle(node).getPropertyValue('--project-hue').trim() })),
  sections: [...document.querySelectorAll('.space-section-heading')].map(node => ({
    label:node.querySelector('.space-section-label strong')?.textContent,
    glyph:node.querySelector('.space-disclosure__type svg')?.getAttribute('class'),
    semantic:node.querySelector('.space-disclosure__type svg')?.getAttribute('data-semantic-icon'),
    href:node.querySelector('.space-disclosure__type use')?.getAttribute('href') ?? null })),
  groupGlyphs: [...document.querySelectorAll('.project-rail-group__header')].map(node => {
    const svg = node.querySelector('svg')
    return { glyph:svg?.getAttribute('class'), semantic:svg?.getAttribute('data-semantic-icon') }
  }),
  pins: [...document.querySelectorAll('.space-pin svg, [data-space-pin-owner] .project-rail-row__icon svg')]
    .filter(node => node.getBoundingClientRect().width > 0).map(node => ({box:rect(node),
      owner:node.closest('[data-space-pin-owner]')?.dataset.spacePinOwner ?? '__scratch__',
      target:rect(node.closest('button')), stroke:getComputedStyle(node).strokeWidth })),
  folders: [...document.querySelectorAll('[data-space-folder]')].map(node => ({
    id:node.dataset.spaceFolder, box:rect(node), fill:getComputedStyle(node).backgroundColor,
    pinned:node.classList.contains('project-rail-folder-block--pinned'),
    ownPins:[...node.querySelectorAll('[data-space-pin-owner]')].map(pin => ({
      owner:pin.dataset.spacePinOwner, parent:pin.dataset.spaceParent, label:pin.getAttribute('aria-label'), box:rect(pin),
      icon:rect(pin.querySelector('.project-rail-row__icon')), title:rect(pin.querySelector('strong')) })),
    nestedFolders:[...node.querySelectorAll('[data-space-folder]')].map(child=>child.dataset.spaceFolder),
    row:rect(node.querySelector('[data-space-nav]')), icon:rect(node.querySelector('.project-rail-row__icon')),
    parentGroup:node.closest('.project-rail-group')?.querySelector('.project-rail-group__label')?.textContent ?? null }))
  }
}
window.spaceVisualRestraint = () => {
  const motes = document.querySelector('.space-motes-section')
  const topics = document.querySelector('.space-topics-section')
  const devices = document.querySelector('.space-devices-title')
  const controls = selector => [...document.querySelectorAll(selector)].map(node => {
    const style = getComputedStyle(node)
    return { active:node.classList.contains('sidebar-toggle-button--active'), box:rect(node), fill:style.backgroundColor,
      shadow:style.boxShadow, radius:style.borderRadius, hovered:node.matches(':hover'), pressed:node.matches(':active') }
  })
  const color = token => {
    const probe = document.createElement('span')
    probe.style.cssText = `position:fixed;left:-10000px;background:var(${token})`
    document.body.append(probe)
    const value = getComputedStyle(probe).backgroundColor
    probe.remove()
    return value
  }
  return { boundaries:[rect(topics).y - rect(motes).bottom, rect(devices).y - rect(topics).bottom],
    rowGap:getComputedStyle(motes).rowGap, sectionContainerGap:getComputedStyle(document.querySelector('.space-topics-tree')).rowGap,
    controls:controls('.project-rail-titlebar .sidebar-toggle-button'), globalControls:controls('[data-global-sidebar-probe] .sidebar-toggle-button'),
    surface2:color('--surface-2'), surface3:color('--surface-3'), indent:parseFloat(getComputedStyle(document.querySelector('.project-rail')).getPropertyValue('--rail-indent')) }
}
createRoot(document.getElementById('root')).render(createElement('div', {
  style: { height: '100vh', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)' }
}, createElement(WorkspaceSidebar), createElement('div', { 'data-global-sidebar-probe':'',
  style:{position:'fixed',left:'-10000px',height:'36px'} }, createElement(SidebarToggleChrome))))
