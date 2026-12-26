import { expect, it } from 'vitest'
import { ICON_GLYPHS, SEMANTIC_ICON_CATALOG, SEMANTIC_ICON_IDS } from '../src/theme/icon-catalog.js'
import { createSemanticIconElement, getSemanticIconCatalog, iconShapes, semanticIconHref, updateIconSprite, removeIconSprite } from '../src/theme/icons.js'
import { GRAPHITE_THEME } from '../src/theme/catalog.js'
import { parseThemeFile, serializeThemeFile, type ThemeIconAsset } from '../src/theme/schema.js'

it('distinguishes the navigator and route reader from each other and from a Mote', () => {
  const human = iconShapes('object.human')
  const context = iconShapes('object.human-context')
  expect(human).toBe(ICON_GLYPHS['human-profile'])
  expect(context).toBe(ICON_GLYPHS['human-folio'])
  expect(new Set([human, context, iconShapes('object.mote'), iconShapes('object.user')].map(mark => JSON.stringify(mark))).size).toBe(4)
  const theme = { 'object.human': { kind: 'glyph', glyph: 'workflow' } } as const
  expect(iconShapes('object.human', theme)).toBe(ICON_GLYPHS.workflow)
  expect(iconShapes('object.human-context', theme)).toBe(context)
  const icons = {
    'object.profile': { kind: 'glyph', glyph: 'human-profile' },
    'object.context': { kind: 'glyph', glyph: 'human-folio' }
  } as const
  const saved = parseThemeFile(serializeThemeFile({ ...GRAPHITE_THEME, icons })).icons
  expect(iconShapes('object.profile', saved)).toBe(ICON_GLYPHS['human-profile'])
  expect(iconShapes('object.context', saved)).toBe(ICON_GLYPHS['human-folio'])
})

it('keeps launch strategies and their binding note independent of similarly drawn actions', () => {
  const override = { kind: 'glyph', glyph: 'workflow' } as const
  const icons = { 'action.repeat': override, 'conversation.message-queue': override, 'action.pin': override }
  const saved = parseThemeFile(serializeThemeFile({ ...GRAPHITE_THEME, icons })).icons
  expect(saved).toEqual(icons)
  expect(iconShapes('object.executor-profiles', saved)).toBe(ICON_GLYPHS['launch-deck'])
  expect(iconShapes('object.executor-round-robin', saved)).toBe(ICON_GLYPHS['repeat-2'])
  expect(iconShapes('object.executor-least-active', saved)).toBe(ICON_GLYPHS['launch-least-active'])
  expect(iconShapes('object.executor-priority', saved)).toBe(ICON_GLYPHS['list-ordered'])
  expect(iconShapes('object.executor-fallback', saved)).toBe(ICON_GLYPHS['launch-fallback'])
  expect(iconShapes('status.executor-profile-bound', saved)).toBe(ICON_GLYPHS.pin)
  expect(iconShapes('object.executor-round-robin', { 'object.executor-round-robin': override })).toBe(ICON_GLYPHS.workflow)
})

it('every declared product meaning has actual default geometry and a collision-free SVG identity', () => {
  expect(SEMANTIC_ICON_IDS.length).toBeGreaterThan(300)
  const hrefs = new Set<string>()
  for (const meaning of SEMANTIC_ICON_IDS) {
    expect(ICON_GLYPHS[SEMANTIC_ICON_CATALOG[meaning].glyph].length, meaning).toBeGreaterThan(0)
    hrefs.add(semanticIconHref(meaning))
  }
  expect(hrefs.size).toBe(SEMANTIC_ICON_IDS.length)
})

it('keeps the Derive group mark distinct from the actions it contains', () => {
  const group = 'object.derived-actions'
  const custom = 'action.derived-action'
  expect(iconShapes(group)).toBe(ICON_GLYPHS['derive-scales'])
  expect(iconShapes(custom)).toBe(ICON_GLYPHS.sparkles)
  expect(iconShapes('action.fork-conversation')).toBe(ICON_GLYPHS['git-fork'])
  const themeChoice = { [group]: { kind: 'glyph', glyph: 'workflow' } } as const
  expect(iconShapes(group, themeChoice)).toBe(ICON_GLYPHS.workflow)
  expect(iconShapes(custom, themeChoice)).toBe(iconShapes(custom))
})

it.each([
  ['object.session', 'session-scroll', 'action.restart-session'],
  ['object.workface', 'workface-panels', 'layout.split-right'],
] as const)('exposes %s as a separately themeable, static menu heading', (id, glyph, action) => {
  const entry = getSemanticIconCatalog().icons.find(icon => icon.id === id)
  expect(entry).toMatchObject({ groupId: 'object', defaultGlyph: glyph })
  const mark = createSemanticIconElement(id, document, { size: 14 })
  expect(mark.querySelector('use')?.getAttribute('href')).toBe(semanticIconHref(id))
  expect(mark.getAttribute('data-icon-animation')).toBeNull()
  expect(iconShapes(id)).toBe(ICON_GLYPHS[glyph])
  const theme = { [id]: { kind: 'glyph', glyph: 'circle' } } as const
  expect(iconShapes(id, theme)).toBe(ICON_GLYPHS.circle)
  expect(iconShapes(action, theme)).toBe(iconShapes(action))
  expect(iconShapes('object.derived-actions', theme)).toBe(ICON_GLYPHS['derive-scales'])
})

it('keeps the Ticket unit independently themeable beside the Goal mark', () => {
  const id = 'object.goal-ticket'
  expect(getSemanticIconCatalog().icons.find(icon => icon.id === id)).toMatchObject({
    groupId: 'object', defaultGlyph: 'goal-ticket-stub'
  })
  expect(iconShapes(id)).toMatchObject([['path', { fill: 'currentColor', stroke: 'none', 'fill-rule': 'evenodd' }]])
  const override = { [id]: { kind: 'glyph', glyph: 'circle' } } as const
  expect(iconShapes(id, override)).toBe(ICON_GLYPHS.circle)
  expect(iconShapes('object.goal', override)).toBe(iconShapes('object.goal'))
})

it('gives the Session Messages button a filled face independent of ordinary mail', () => {
  const id = 'object.session-messages'
  expect(getSemanticIconCatalog().icons.find(icon => icon.id === id)?.defaultGlyph).toBe('messages-envelope')
  const face = iconShapes(id)
  expect(face).toHaveLength(1)
  expect(face[0]).toMatchObject(['path', { fill: 'currentColor', stroke: 'none', 'fill-rule': 'evenodd' }])
  expect(iconShapes(id, { 'object.mail': { kind: 'glyph', glyph: 'x' } })).toBe(face)
  const overrides = { [id]: { kind: 'glyph', glyph: 'mail' } } as const
  expect(iconShapes(id, overrides)).toBe(ICON_GLYPHS.mail)
  expect(iconShapes('object.mail', { 'object.session-messages': { kind: 'glyph', glyph: 'x' } })).toBe(ICON_GLYPHS.mail)
})

it('discovers Automation as an object and applies its theme glyph to the retained sprite identity', () => {
  expect(getSemanticIconCatalog().icons.find(icon => icon.id === 'object.automation')).toMatchObject({ label: 'Automation', groupId: 'object', defaultGlyph: 'automation-route' })
  const id = semanticIconHref('object.automation').slice(1)
  try {
    updateIconSprite(document, GRAPHITE_THEME, '#ffffff')
    const original = document.getElementById(id)!.innerHTML
    expect(document.getElementById(id)!.querySelectorAll('path,rect').length).toBeGreaterThan(0)
    updateIconSprite(document, { ...GRAPHITE_THEME, icons: { ...GRAPHITE_THEME.icons, 'object.automation': { kind: 'glyph', glyph: 'x' } } }, '#ffffff')
    expect(document.getElementById(id)!.innerHTML).not.toBe(original)
    updateIconSprite(document, GRAPHITE_THEME, '#ffffff')
    expect(document.getElementById(id)!.innerHTML).toBe(original)
  } finally { removeIconSprite(document) }
})

const originPeers = ['object.branch', 'object.agent-creation', 'object.agent-created-others', 'object.derived-actions'] as const

it('distinguishes Agent origins from Git branches, creation, and the Derive menu', () => {
  const origin = iconShapes('object.agent-derivation')
  for (const peer of originPeers) expect(origin, peer).not.toEqual(iconShapes(peer))
})

it.each([
  ['action.preview', 'View preview', 'action', 'eye', ['action.reveal', 'action.inspect']],
  ['object.agent-derivation', 'Derived from another Agent', 'object', 'agent-derivation', originPeers],
] as const)('discovers %s and projects its theme choices independently of neighboring marks', (name, label, groupId, defaultGlyph, related) => {
  expect(getSemanticIconCatalog().icons.find(icon => icon.id === name)).toMatchObject({ label, groupId, defaultGlyph })
  expect(iconShapes(name)).toBe(ICON_GLYPHS[defaultGlyph])
  const node = createSemanticIconElement(name, document, { size: 12 })
  document.body.append(node)
  const id = semanticIconHref(name).slice(1)
  try {
    for (const mode of ['dark', 'light'] as const) {
      const color = GRAPHITE_THEME.variants[mode].colors.text
      updateIconSprite(document, GRAPHITE_THEME, color)
      const original = document.getElementById(id)!.innerHTML
      const peers = related.map(id => document.getElementById(semanticIconHref(id).slice(1))!.innerHTML)
      expect(node.tagName.toLowerCase()).toBe('svg'); expect(node.getAttribute('data-icon-animation')).toBeNull()
      expect(node.querySelector('use')?.getAttribute('href')).toBe(semanticIconHref(name))
      const choices: ThemeIconAsset[] = [{ kind: 'glyph', glyph: 'x' }, { kind: 'paths', paths: [{ d: 'M4 4H20V20H4Z' }] }]
      for (const choice of choices) {
        const theme = { ...GRAPHITE_THEME, icons: { ...GRAPHITE_THEME.icons, [name]: choice } }
        expect(parseThemeFile(serializeThemeFile(theme)).icons[name]).toEqual(choice)
        updateIconSprite(document, theme, color)
        expect(document.getElementById(id)!.innerHTML).not.toBe(original)
        expect(node.isConnected).toBe(true)
        expect(related.map(id => document.getElementById(semanticIconHref(id).slice(1))!.innerHTML)).toEqual(peers)
      }
      updateIconSprite(document, GRAPHITE_THEME, color)
      expect(document.getElementById(id)!.innerHTML).toBe(original)
    }
  } finally { node.remove(); removeIconSprite(document) }
})

it('keeps the two solid Composer actions independently themeable from ordinary submit and stop', () => {
  const roles = [
    ['conversation.send-draft', 'composer-send-up', 'path', 'action.submit', 'arrow-up'],
    ['conversation.interrupt-turn', 'composer-interrupt-square', 'rect', 'action.stop', 'square'],
  ] as const
  const directory = getSemanticIconCatalog().icons
  for (const [role, glyph, shape, globalRole, globalGlyph] of roles) {
    expect(directory.find(entry => entry.id === role)).toMatchObject({ groupId: 'conversation', defaultGlyph: glyph })
    expect(iconShapes(role)).toMatchObject([[shape, { fill: 'currentColor', stroke: 'none' }]])
    const override = { [role]: { kind: 'glyph', glyph: 'x' } } as const
    expect(iconShapes(role, override)).toBe(ICON_GLYPHS.x)
    expect(iconShapes(globalRole, override)).toBe(ICON_GLYPHS[globalGlyph])
    expect(iconShapes(role, { [globalRole]: { kind: 'glyph', glyph: 'x' } })).toBe(ICON_GLYPHS[glyph])
  }
})

it('distinguishes local and remote home directories at rail size without changing ordinary folders', () => {
  const local = 'object.home-directory-local', remote = 'object.home-directory-remote'
  const catalog = getSemanticIconCatalog()
  for (const [id, glyph] of [[local, 'home-directory-local'], [remote, 'home-directory-remote']] as const) {
    expect(catalog.icons.find(icon => icon.id === id)).toMatchObject({ groupId: 'object', defaultGlyph: glyph })
    expect(iconShapes(id)).toMatchObject([['path', { fill: 'currentColor', stroke: 'none' }]])
    const node = createSemanticIconElement(id, document, { size: 12 })
    expect(node.querySelector('use')?.getAttribute('href')).toBe(semanticIconHref(id))
    expect(node.getAttribute('data-icon-animation')).toBeNull()
  }
  expect(iconShapes(local)).not.toEqual(iconShapes(remote))
  const icons = { [remote]: { kind: 'glyph', glyph: 'circle' } } as const
  expect(iconShapes(remote, icons)).toBe(ICON_GLYPHS.circle)
  expect(iconShapes(local, icons)).toBe(ICON_GLYPHS['home-directory-local'])
  expect(iconShapes('object.folder', icons)).toBe(ICON_GLYPHS.folder)
})

it('distinguishes completion and disconnection at rest while honoring saved presence drawings', () => {
  // The ordinary circle depends on the theme's line width, which can shrink below a pixel.
  for (const id of ['status.presence-unknown', 'status.presence-running'] as const) {
    expect(iconShapes(id)).toBe(ICON_GLYPHS['presence-ring'])
    expect(iconShapes(id, { [id]: { kind: 'glyph', glyph: 'circle' } })).toBe(ICON_GLYPHS.circle)
  }
  expect(iconShapes('status.presence-done')).not.toEqual(iconShapes('status.presence-working'))
  expect(iconShapes('status.presence-disconnected')).not.toEqual(iconShapes('status.presence-unknown'))
  const saved = {
    'status.presence-done': { kind: 'glyph', glyph: 'status-dot' },
    'status.presence-disconnected': { kind: 'glyph', glyph: 'circle' }
  } as const
  expect(iconShapes('status.presence-done', saved)).toBe(ICON_GLYPHS['status-dot'])
  expect(iconShapes('status.presence-disconnected', saved)).toBe(ICON_GLYPHS.circle)
})
