import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BrowserToolbarConfig } from '../../../shared/contracts'
import { BROWSER_TOOLBAR_ITEM_ORDER } from '../../../shared/browser-toolbar'
import { BROWSER_TOOLBAR_ITEM_LABELS } from '../lib/browser-toolbar'
import { useSettingDraftFields, useSettingDraftRecord, type SettingDraftState } from './settings/use-setting-draft'
import { useSettingsSave } from './settings/SettingsSaveBar'

const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionAdjustIcon = semanticIconComponent('action.adjust')
const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')

type ToolbarDraft = SettingDraftState<BrowserToolbarConfig>

export function useBrowserToolbarEdit() {
  const [record, setRecord] = useState<ToolbarDraft>()
  const [open, setOpen] = useState(false)
  // Keep ordinary page activity out of the memoized tools panel.
  return useMemo(() => ({ record, setRecord, open, setOpen }), [record, open])
}

export type BrowserToolbarEdit = ReturnType<typeof useBrowserToolbarEdit>

// A submitted draft stays frozen, but unedited tools still follow new publications.
export function browserToolbarValue(saved: BrowserToolbarConfig, draft: ToolbarDraft | undefined) {
  if (!draft) return saved
  const { value, expected } = draft
  const result = { ...saved }
  for (const item of BROWSER_TOOLBAR_ITEM_ORDER) {
    if (value[item] !== expected[item]) result[item] = value[item]
  }
  return result
}

type PreferencesProps = {
  toolbar: BrowserToolbarConfig
  onSave(toolbar: BrowserToolbarConfig, expected: BrowserToolbarConfig): Promise<void>
  visible?: boolean
}

export function BrowserToolbarPreferences(props: PreferencesProps) {
  const draft = useSettingDraftRecord(props.toolbar)
  return <ToolbarEditor {...props} draft={draft} />
}

export function BrowserToolbarPreview({ edit, ...props }: PreferencesProps & { edit: BrowserToolbarEdit }) {
  const { record, setRecord } = edit
  const initial = record ?? { value: props.toolbar, expected: props.toolbar, saving: false }
  const draft = useSettingDraftFields(props.toolbar, initial, update => setRecord(current => update(current ?? initial)))
  return <ToolbarEditor {...props} draft={draft} preview={edit} />
}

function ToolbarEditor({ toolbar, onSave, visible = true, draft, preview }: PreferencesProps & {
  draft: ReturnType<typeof useSettingDraftRecord<BrowserToolbarConfig>>
  preview?: BrowserToolbarEdit
}) {
  const open = preview?.open
  const setOpen = preview?.setOpen
  const displayed = browserToolbarValue(toolbar, draft)
  const saveState = useSettingsSave()
  const busy = draft.saving
  const details = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)
  const saveActions = useRef<HTMLDivElement>(null)
  const saveError = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    if (!visible) setOpen?.(false)
  }, [visible, setOpen])

  useLayoutEffect(() => {
    if (!visible || !open || !saveState.error) return
    const actions = saveActions.current
    const error = saveError.current
    const rail = error?.closest<HTMLElement>('.browser-management-rail')
    if (!actions || !error || !rail?.clientHeight) return
    const viewportTop = rail.getBoundingClientRect().top + rail.clientTop
    const overflow = error.getBoundingClientRect().bottom - (viewportTop + rail.clientHeight)
    // Keep the retry and the beginning of a long error together in a short pane.
    const delta = Math.min(actions.getBoundingClientRect().top - viewportTop, Math.max(0, overflow))
    if (delta) rail.scrollTop += delta
  }, [open, saveState.error, visible])

  function cancelPreview(): void {
    setOpen?.(false)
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
      if (preview && details.current?.open && event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        cancelPreview()
      }
    }}>
      <details ref={details} open={open} onToggle={event => setOpen?.(event.currentTarget.open)}>
        <summary ref={summary} aria-label="Browser bar settings">
          {busy ? <ThemeStatusLoadingIcon animation="spin" size={14} /> : <ThemeActionAdjustIcon size={14} />}
          <strong>Browser bar</strong>{draft.dirty ? <small>{preview && open ? 'Unsaved preview' : 'Unsaved'}</small> : null}<ThemeNavigationDisclosureIcon size={13} />
        </summary>
        <div className="browser-tools-preferences__body">
          <p>{preview ? 'Preview in this pane. Save to apply to all Browser panes.' : 'External open is always visible. Narrow panes keep More available.'}</p>
          <div className="browser-tools-preferences__items">
            {BROWSER_TOOLBAR_ITEM_ORDER.map((item) => (
              <label key={item}>
                <input
                  type="checkbox"
                  checked={displayed[item]}
                  disabled={busy}
                  onChange={(event) => draft.setField(item, event.target.checked)}
                />
                <span>{BROWSER_TOOLBAR_ITEM_LABELS[item]}</span>
              </label>
            ))}
          </div>
          {preview ? <p>Tools that don’t fit move into More. Required actions keep More available.</p> : null}
          <div ref={saveActions} className="browser-tools-preferences__actions">
            <Button type="button" disabled={!draft.dirty || (!preview && busy)} aria-disabled={busy || undefined}
              onClick={() => { if (!busy) void save() }}>
              {busy ? <ThemeStatusLoadingIcon animation="spin" size={12} /> : null}
              {busy ? 'Saving…' : 'Save Browser bar'}
            </Button>
            {preview ? <Button type="button" onClick={cancelPreview}>{busy ? 'Close preview' : 'Cancel'}</Button> : null}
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
