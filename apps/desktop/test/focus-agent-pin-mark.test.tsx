// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { getSemanticIconCatalog, removeIconSprite, semanticIconHref, updateIconSprite, type SemanticIconId } from '@agentmux/client-ui/icons'
import { GRAPHITE_THEME } from '../../../packages/client-ui/src/theme/catalog'
import { FocusAgentPinMark } from '../src/renderer/src/components/FocusAgentPinMark'

it('resolves the two Focus pin placements independently through the theme sprite', () => {
  const only = 'object.focus-pinned-only'
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<><FocusAgentPinMark mode="both" /><FocusAgentPinMark mode="pinned-only" /></>)
  expect(Array.from(host.querySelectorAll('[data-focus-pin-mark]'), svg => [
    svg.getAttribute('width'), svg.querySelector('use')?.getAttribute('href'),
  ])).toEqual([['14', semanticIconHref('action.pin')], ['14', semanticIconHref(only)]])
  expect(getSemanticIconCatalog().icons.find(icon => icon.id === only)?.defaultGlyph).toBe('coiled-dragon-pin')

  try {
    const color = GRAPHITE_THEME.variants.dark.colors.text
    updateIconSprite(document, GRAPHITE_THEME, color)
    const symbol = (id: SemanticIconId) => document.getElementById(semanticIconHref(id).slice(1))!
    const ordinary = () => [symbol('action.pin').innerHTML, symbol('action.unpin').innerHTML]
    const originalPins = ordinary()
    const dragon = symbol(only)
    expect(new Set([...originalPins, dragon.innerHTML]).size).toBe(3)
    expect(dragon.querySelector('path[fill-rule="evenodd"]')).toBeTruthy()
    const customPath = 'M3 4H20V17Z'
    updateIconSprite(document, { ...GRAPHITE_THEME, icons: { [only]: { kind: 'paths', paths: [{ d: customPath }] } } }, color)
    const custom = symbol(only)
    expect(custom.children.length).toBe(1)
    expect(custom.firstElementChild?.getAttribute('d')).toBe(customPath)
    expect(ordinary()).toEqual(originalPins)
  } finally {
    removeIconSprite(document)
  }
})
