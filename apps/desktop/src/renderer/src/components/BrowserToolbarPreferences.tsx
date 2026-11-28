import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BrowserToolbarConfig } from '../../../shared/contracts'
import { BROWSER_TOOLBAR_ITEM_ORDER } from '../../../shared/browser-toolbar'
import { BROWSER_TOOLBAR_ITEM_LABELS } from '../lib/browser-toolbar'
import { useSettingDraftRecord } from './settings/use-setting-draft'
import { useSettingsSave } from './settings/SettingsSaveBar'

const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionAdjustIcon = semanticIconComponent('action.adjust')
const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')


export function BrowserToolbarPreferences({
  toolbar,
  onSave,
  visible = true,
  onPreviewChange
}: {
  toolbar: BrowserToolbarConfig
  onSave(toolbar: BrowserToolbarConfig, expected: BrowserToolbarConfig): Promise<void>
  visible?: boolean
  onPreviewChange?: ((toolbar: BrowserToolbarConfig | undefined) => void) | undefined
}) {
  const draft = useSettingDraftRecord(toolbar)
  const saveState = useSettingsSave()
  const busy = saveState.saving
  const details = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)
  const saveActions = useRef<HTMLDivElement>(null)
  const saveError = useRef<HTMLParagraphElement>(null)
  const [open, setOpen] = useState(false)

  useLayoutEffect(() => {
    let preview: BrowserToolbarConfig | undefined
    if (visible && open && draft.dirty && onPreviewChange) {
      // Unedited fields follow the latest saved settings, even during an in-flight save.
      preview = { ...toolbar }
      for (const item of BROWSER_TOOLBAR_ITEM_ORDER) {
        if (draft.value[item] !== draft.expected[item]) preview[item] = draft.value[item]
      }
    }
    onPreviewChange?.(preview)
  }, [visible, open, toolbar, draft.dirty, draft.value, draft.expected, onPreviewChange])
  useLayoutEffect(() => () => onPreviewChange?.(undefined), [onPreviewChange])

  useEffect(() => {
    if (onPreviewChange && !visible) {
      if (details.current) details.current.open = false
      setOpen(false)
    }
  }, [onPreviewChange, visible])

  useLayoutEffect(() => {
    if (!visible || !open || !saveState.error || !onPreviewChange) return
    const actions = saveActions.current
    const error = saveError.current
    const rail = error?.closest<HTMLElement>('.browser-management-rail')
    if (!actions || !error || !rail?.clientHeight) return
    const viewportTop = rail.getBoundingClientRect().top + rail.clientTop
    const overflow = error.getBoundingClientRect().bottom - (viewportTop + rail.clientHeight)
    // Keep the retry and the beginning of a long error together in a short pane.
    const delta = Math.min(actions.getBoundingClientRect().top - viewportTop, Math.max(0, overflow))
    if (delta) rail.scrollTop += delta
  }, [onPreviewChange, open, saveState.error, visible])

  function cancelPreview(): void {
    if (details.current) details.current.open = false
    setOpen(false)
    if (!busy) {
      draft.useSaved()
      saveState.resolve()
    }
    summary.current?.focus()
  }

  async function save(): Promise<void> {
    const submitted = draft.beginSave()
    submitted.finish(await saveState.run(() => onSave(submitted.value, submitted.expected)))
  }

  return (
    <section className="browser-tools-preferences" aria-label="Browser bar visibility" onKeyDown={event => {
      if (onPreviewChange && details.current?.open && event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        cancelPreview()
      }
    }}>
      <details ref={details} onToggle={event => setOpen(event.currentTarget.open)}>
        <summary ref={summary} aria-label="Browser bar settings">
          {busy ? <ThemeStatusLoadingIcon animation="spin" size={14} /> : <ThemeActionAdjustIcon size={14} />}
          <strong>Browser bar</strong>{draft.dirty ? <small>{onPreviewChange && open ? 'Unsaved preview' : 'Unsaved'}</small> : null}<ThemeNavigationDisclosureIcon size={13} />
        </summary>
        <div className="browser-tools-preferences__body">
          <p>{onPreviewChange ? 'Preview in this pane. Save to apply to all Browser panes.' : 'External open is always visible. Narrow panes keep More available.'}</p>
          <div className="browser-tools-preferences__items">
            {BROWSER_TOOLBAR_ITEM_ORDER.map((item) => (
              <label key={item}>
                <input
                  type="checkbox"
                  checked={draft.value[item]}
                  disabled={busy}
                  onChange={(event) => draft.setField(item, event.target.checked)}
                />
                <span>{BROWSER_TOOLBAR_ITEM_LABELS[item]}</span>
              </label>
            ))}
          </div>
          {onPreviewChange ? <p>Tools that don’t fit move into More. Required actions keep More available.</p> : null}
          <div ref={saveActions} className="browser-tools-preferences__actions">
            <Button type="button" disabled={!draft.dirty || (!onPreviewChange && busy)} aria-disabled={busy || undefined}
              onClick={() => { if (!busy) void save() }}>
              {busy ? <ThemeStatusLoadingIcon animation="spin" size={12} /> : null}
              {busy ? 'Saving…' : 'Save Browser bar'}
            </Button>
            {onPreviewChange ? <Button type="button" onClick={cancelPreview}>{busy ? 'Close preview' : 'Cancel'}</Button> : null}
          </div>
        </div>
      </details>
      {saveState.error ? <p ref={saveError} className="settings-inline-error" role="alert">{saveState.error}</p> : null}
      {saveState.conflict ? <div className="browser-tools-preferences__actions">
        <Button type="button" onClick={() => { draft.useSaved(); saveState.resolve() }}>Use saved</Button>
        <Button type="button" onClick={() => { draft.keepMine(); saveState.resolve() }}>Keep mine</Button>
      </div> : null}
    </section>
  )
}
