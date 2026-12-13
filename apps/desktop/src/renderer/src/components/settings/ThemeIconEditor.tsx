import { Button } from '@agentmux/client-ui/components/Button'
import { createElement, memo, useCallback, useEffect, useId, useState } from 'react'
import { ComposerTextarea, NativeSelect, SearchInput } from '@agentmux/client-ui/input'
import { getSemanticIconCatalog, iconShapes, ICON_GLYPHS, type IconShape, type SemanticIconId } from '@agentmux/client-ui/icons'
import { iconAssetSchema, type ThemeDocument, type ThemeIconAsset } from '@agentmux/client-ui/theme'

const catalog = getSemanticIconCatalog()
const meanings = catalog.icons.map(icon => ({
  ...icon,
  search: `${icon.id} ${icon.label} ${icon.description} ${icon.defaultGlyph}`.toLowerCase()
}))

// Draft previews use inline geometry so they never replace the live window's sprite.
function reactAttribute(name: string) {
  if (name.startsWith('data-') || name.startsWith('aria-')) return name
  return name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

const Drawing = memo(function Drawing({ shapes, style, size = 24 }: {
  shapes: readonly IconShape[]; style: ThemeDocument['iconStyle']; size?: number
}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={style.strokeWidth} strokeLinecap={style.linecap} strokeLinejoin={style.linejoin}
    aria-hidden="true" focusable="false">
    {shapes.map(([tag, attributes], key) => {
      const props = Object.fromEntries(Object.entries(attributes).map(([name, value]) => [reactAttribute(name), value]))
      return createElement(tag, { ...props, key })
    })}
  </svg>
})

const Meaning = memo(function Meaning({ icon, asset, style, selected, onSelect }: {
  icon: typeof meanings[number]; asset: ThemeIconAsset | undefined; style: ThemeDocument['iconStyle']
  selected: boolean; onSelect: (id: SemanticIconId) => void
}) {
  return <button type="button" className="theme-icon-editor__meaning" aria-label={`Edit ${icon.id}`}
    aria-pressed={selected} onClick={() => onSelect(icon.id)}>
    <Drawing shapes={iconShapes(icon.id, asset && { [icon.id]: asset })} style={style} size={20} />
    <span><strong>{icon.label}</strong><code>{icon.id}</code></span>
    {asset ? <span className="theme-icon-editor__badge">Edited</span> : null}
  </button>
})

/** Edits data-only geometry; every actual consumer keeps its own action and accessible name. */
export function ThemeIconEditor({ draft, onChange, onValidation }: {
  draft: ThemeDocument; onChange: (icons: ThemeDocument['icons'], style: ThemeDocument['iconStyle']) => void
  onValidation: (message: string) => void
}) {
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('')
  const [modified, setModified] = useState(false)
  const [glyphQuery, setGlyphQuery] = useState('')
  const [library, setLibrary] = useState(false)
  const [selected, setSelected] = useState<SemanticIconId>('action.close')
  const [raw, setRaw] = useState<Record<string, { text: string; error: string }>>({})
  const pathId = useId()
  const pathError = raw[selected]?.error
  const asset = draft.icons[selected]
  const select = useCallback((id: SemanticIconId) => {
    setSelected(id)
    setLibrary(false)
    setGlyphQuery('')
  }, [])
  const meaning = meanings.find(icon => icon.id === selected)!
  const drawingName = asset?.kind === 'paths' ? 'Custom paths' : asset?.glyph ?? meaning.defaultGlyph
  const term = query.trim().toLowerCase()
  const matches = meanings.filter(icon => {
    if (group && icon.groupId !== group) return false
    const override = draft.icons[icon.id]
    if (modified && !override) return false
    return icon.search.includes(term) || (override?.kind === 'glyph' && override.glyph.includes(term))
  })
  const glyphTerm = glyphQuery.trim().toLowerCase()
  const glyphs = library ? catalog.glyphs.filter(id => id.includes(glyphTerm)) : []
  useEffect(() => { onValidation(Object.entries(raw).filter(([, item]) => item.error).map(([id, item]) => `${id}: ${item.error}`).join('; ')) }, [raw, onValidation])
  function replace(value: ThemeIconAsset | undefined) {
    const icons = { ...draft.icons }
    if (value) icons[selected] = value; else delete icons[selected]
    onChange(icons, draft.iconStyle)
    setRaw(current => { const next = { ...current }; delete next[selected]; return next })
  }
  function paths(text: string) {
    let checked: ReturnType<typeof iconAssetSchema.safeParse>
    try { checked = iconAssetSchema.safeParse({ kind: 'paths', paths: JSON.parse(text) }) }
    catch { setRaw(current => ({ ...current, [selected]: { text, error: 'Enter a JSON array of path objects with d and optional fill.' } })); return }
    const error = checked.success ? '' : checked.error.issues.map(issue => issue.message).join('; ')
    setRaw(current => ({ ...current, [selected]: { text, error } }))
    if (checked.success) onChange({ ...draft.icons, [selected]: checked.data }, draft.iconStyle)
  }
  return <section className="theme-icon-editor" aria-label="Semantic icon editor">
    <div className="theme-icon-editor__heading"><h3>Semantic icons</h3><span>{catalog.icons.length} meanings · {Object.keys(draft.icons).length} modified</span></div>
    <p className="settings-hint">Changes apply to this meaning across Desktop and Mobile, even when other meanings use the same drawing.</p>
    <div className="theme-icon-editor__filters">
      <div className="theme-icon-editor__search"><span>Find a meaning</span><SearchInput aria-label="Find semantic icon" clearLabel="Clear semantic icon search" value={query} onValueChange={setQuery} placeholder="Search by meaning, ID or drawing…" /></div>
      <label><span>Function</span><NativeSelect aria-label="Semantic icon group" value={group} onChange={event => setGroup(event.target.value)}><option value="">All functions</option>{catalog.groups.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</NativeSelect></label>
      <label className="theme-icon-editor__modified"><input type="checkbox" checked={modified} onChange={event => setModified(event.target.checked)} /><span>Modified only</span></label>
    </div>
    <div className="theme-icon-editor__workspace">
      <div className="theme-icon-editor__inventory">
        <div className="theme-icon-editor__count" role="status">{matches.length} {matches.length === 1 ? 'meaning' : 'meanings'}{group ? ` · ${catalog.groups.find(item => item.id === group)?.label}` : ''}</div>
        <div className="theme-icon-editor__meanings" role="group" aria-label="Semantic icon meanings">
          {matches.map(icon => <Meaning key={icon.id} icon={icon} asset={draft.icons[icon.id]}
            style={draft.iconStyle} selected={selected === icon.id} onSelect={select} />)}
          {!matches.length ? <div className="theme-icon-editor__empty"><p>No meanings match these filters.</p><Button type="button" onClick={() => { setQuery(''); setGroup(''); setModified(false) }}>Clear filters</Button></div> : null}
        </div>
      </div>
      <div className="theme-icon-editor__detail" aria-label="Selected semantic icon">
        <header>
          <h4>{meaning.label}</h4><code>{selected}</code>
          <p>{meaning.description}</p>
        </header>
        <div className="theme-icon-editor__comparison">
          {[
            { label: 'Default', name: meaning.defaultGlyph, shapes: iconShapes(selected) },
            { label: 'Current', name: drawingName, shapes: iconShapes(selected, draft.icons) }
          ].map(({ label, name, shapes }) => {
            return <div key={label}>
              <span>{label}</span>
              <div className="theme-icon-editor__sizes">
                {[14, 24].map(size => <span key={size}>
                  <Drawing shapes={shapes} style={draft.iconStyle} size={size} />
                  <small>{size}px</small>
                </span>)}
              </div>
              <code>{name}</code>
            </div>
          })}
        </div>
        <div className="theme-icon-editor__drawing-actions">
          <Button type="button" aria-expanded={library} onClick={() => setLibrary(value => !value)}>Choose a drawing</Button>
          <Button type="button" disabled={!asset && !raw[selected]} onClick={() => replace(undefined)}>Restore default drawing</Button>
        </div>
        {library ? <div className="theme-icon-editor__library">
          <div className="theme-icon-editor__search"><span>Drawing library · {glyphs.length}</span><SearchInput aria-label="Find icon drawing" clearLabel="Clear icon drawing search" value={glyphQuery} onValueChange={setGlyphQuery} placeholder="Search drawings, e.g. circle-play" /></div>
          <div className="theme-icon-editor__glyphs" role="group" aria-label="Icon drawing library">{glyphs.map(id => <button type="button" key={id} title={id} aria-label={`Use ${id}`} aria-pressed={asset?.kind === 'glyph' && asset.glyph === id} onClick={() => replace({ kind: 'glyph', glyph: id })}><Drawing shapes={ICON_GLYPHS[id]} style={draft.iconStyle} /><span>{id}</span></button>)}</div>
          {!glyphs.length ? <p className="settings-hint">No drawings match this search.</p> : null}
        </div> : null}
        <details className="theme-icon-editor__advanced" open={asset?.kind === 'paths' || Boolean(raw[selected]) ? true : undefined}>
          <summary>Custom path asset</summary>
          {asset?.kind !== 'paths' ? <Button type="button" onClick={() => { setLibrary(false); replace({ kind: 'paths', paths: [{ d: 'M6 6 L18 18 M18 6 L6 18' }] }) }}>Use custom paths</Button> : null}
          {asset?.kind === 'paths' ? <label className="theme-icon-editor__paths"><span>Path asset · fixed 24 × 24 viewBox</span><ComposerTextarea aria-label="Semantic icon paths" aria-invalid={Boolean(pathError) || undefined} aria-describedby={pathError ? `${pathId}-hint ${pathId}-error` : `${pathId}-hint`} rows={5} spellCheck={false} value={raw[selected]?.text ?? JSON.stringify(asset.paths, null, 2)} onValueChange={paths} /><small id={`${pathId}-hint`}>JSON path objects with d and optional fill (none or currentColor). Assets are included in the theme file.</small></label> : <p className="settings-hint">For drawings outside the library, use a bounded path asset.</p>}
        </details>
        {pathError ? <p id={`${pathId}-error`} role="alert" className="settings-error">{pathError} The last valid drawing is retained.</p> : null}
      </div>
    </div>
    <div className="theme-editor__parameters">
      <label><span>Icon stroke</span><input type="range" aria-label="Theme icon stroke width" min="1" max="2.5" step="0.25" value={draft.iconStyle.strokeWidth} onChange={event => onChange(draft.icons, { ...draft.iconStyle, strokeWidth: Number(event.target.value) })} /><small>{draft.iconStyle.strokeWidth}</small></label>
      <label><span>Line ends</span><NativeSelect aria-label="Theme icon line ends" value={draft.iconStyle.linecap} onChange={event => onChange(draft.icons, { ...draft.iconStyle, linecap: event.target.value as ThemeDocument['iconStyle']['linecap'] })}>{(['round', 'square', 'butt'] as const).map(id => <option key={id}>{id}</option>)}</NativeSelect></label>
      <label><span>Line joins</span><NativeSelect aria-label="Theme icon line joins" value={draft.iconStyle.linejoin} onChange={event => onChange(draft.icons, { ...draft.iconStyle, linejoin: event.target.value as ThemeDocument['iconStyle']['linejoin'] })}>{(['round', 'miter', 'bevel'] as const).map(id => <option key={id}>{id}</option>)}</NativeSelect></label>
    </div>
    <p className="settings-hint">Enable “Preview in this window” to try the drawing on actual controls.</p>
  </section>
}
