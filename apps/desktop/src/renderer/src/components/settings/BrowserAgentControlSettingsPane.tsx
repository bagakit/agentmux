import { NativeSelect, Switch } from '@agentmux/client-ui/input'
import { useId } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import {
  BROWSER_AGENT_CONTROL_LIMITS, BROWSER_AGENT_GLOW_BLENDS, BROWSER_AGENT_GLOW_ANIMATIONS,
  DEFAULT_BROWSER_AGENT_CONTROL, resolveBrowserAgentControl, type BrowserAgentControlPreferences
} from '../../../../shared/browser-agent-control'
import { BrowserAgentControlPreview } from './BrowserAgentControlPreview'
import { useSettingDraftRecord } from './use-setting-draft'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { useSettingsPreviewReturn } from './use-settings-preview-return'
import './agent-takeover-settings.css'

const PreviewIcon = semanticIconComponent('action.preview')
type NumericPreference = keyof typeof BROWSER_AGENT_CONTROL_LIMITS
export function BrowserAgentControlSettingsPane({ preferences, active, onSave }: {
  preferences: Partial<BrowserAgentControlPreferences> | undefined
  active: boolean
  onSave(value: BrowserAgentControlPreferences, expected: BrowserAgentControlPreferences): Promise<void>
}) {
  const saved = resolveBrowserAgentControl(preferences), draft = useSettingDraftRecord(saved), saveState = useSettingsSave(), id = useId()
  const value = draft.value
  const preview = useSettingsPreviewReturn('Cursor & discussion')
  const defaultsSelected = (Object.keys(DEFAULT_BROWSER_AGENT_CONTROL) as (keyof BrowserAgentControlPreferences)[]).every(key => value[key] === DEFAULT_BROWSER_AGENT_CONTROL[key])
  async function save() {
    const submitted = draft.beginSave()
    submitted.finish(await saveState.run(() => onSave(submitted.value, submitted.expected)))
  }
  function toggle(key: 'showCursor' | 'showCursorLabel' | 'showDiscussion' | 'pointerTween' | 'clickRipple' | 'glowEnabled', title: string, note?: string) {
    return <label className="browser-agent-control__toggle" data-settings-field={key} data-settings-preview-label={title}>
      <span><strong>{title}</strong>{note ? <small>{note}</small> : null}</span>
      <Switch checked={value[key]} onChange={event => draft.setField(key, event.target.checked)} />
    </label>
  }
  function slider(key: NumericPreference, title: string, unit: string) {
    const { min, max, step } = BROWSER_AGENT_CONTROL_LIMITS[key]
    return <label className="browser-agent-control__range" data-settings-field={key} data-settings-preview-label={title} htmlFor={`${id}-${key}`}>
      <span>{title}<output htmlFor={`${id}-${key}`}>{key === 'glowOpacity' ? Math.round(value[key] * 100) : value[key]}{unit}</output></span>
      <input id={`${id}-${key}`} type="range" min={min} max={max} step={step} value={value[key]} onChange={event => draft.setField(key, Number(event.target.value))} />
    </label>
  }
  function previewButton(group: string, title: string) {
    return <Button type="button" className="settings-preview-open" data-settings-preview-open={group} data-settings-preview-title={title} onClick={event => preview.open(event.currentTarget)}><PreviewIcon size={14} />View preview</Button>
  }
  return <div ref={preview.rootRef} className="settings-pane-stack browser-agent-control-settings" onFocusCapture={preview.remember} onInputCapture={preview.remember} onChangeCapture={preview.remember} onClickCapture={preview.remember}>
    <p className="settings-group-note">These effects only change what you see. Browser Use and each Profile control Agent access.</p>
    <div className="browser-agent-control__layout">
      <div className="browser-agent-control__editor">
        <section className="settings-group" data-settings-preview-group="cursor">
          <header><span>Cursor & discussion</span></header>
          {toggle('showCursor', 'Show agent cursor')}
          {toggle('showCursorLabel', 'Show avatar & title')}
          {toggle('showDiscussion', 'Show discussion box', 'Open alongside agent activity. You can always open it yourself.')}
          {toggle('pointerTween', 'Animate cursor movement')}
          {toggle('clickRipple', 'Show click ripple')}
          {previewButton('cursor', 'Cursor & discussion')}
        </section>
        <section className="settings-group" data-settings-preview-group="glow">
          <header><span>Inner glow</span></header>
          {toggle('glowEnabled', 'Highlight page edges', 'A steady fine edge marks agent control. The soft inner glow can blend and animate.')}
          <div className="browser-agent-control__pair">
            <label className="browser-agent-control__color" data-settings-field="glowColor" data-settings-preview-label="Glow color"><span>Color</span><span><input aria-label="Glow color" type="color" value={value.glowColor} onChange={event => draft.setField('glowColor', event.target.value)} /><code>{value.glowColor.toUpperCase()}</code></span></label>
            <label data-settings-field="glowBlend" data-settings-preview-label="Glow blend"><span>Blend</span><NativeSelect aria-label="Glow blend" value={value.glowBlend} onChange={event => draft.setField('glowBlend', event.target.value as BrowserAgentControlPreferences['glowBlend'])}>{BROWSER_AGENT_GLOW_BLENDS.map(blend => <option key={blend} value={blend}>{blend[0]!.toUpperCase() + blend.slice(1)}</option>)}</NativeSelect></label>
          </div>
          {slider('glowWidth', 'Width', ' px')}
          {slider('glowOpacity', 'Intensity', '%')}
          <label className="browser-agent-control__select" data-settings-field="glowAnimation" data-settings-preview-label="Glow animation"><span>Animation</span><NativeSelect aria-label="Glow animation" value={value.glowAnimation} onChange={event => draft.setField('glowAnimation', event.target.value as BrowserAgentControlPreferences['glowAnimation'])}>{BROWSER_AGENT_GLOW_ANIMATIONS.map(animation => <option key={animation} value={animation}>{animation === 'none' ? 'Static' : animation[0]!.toUpperCase() + animation.slice(1)}</option>)}</NativeSelect></label>
          {previewButton('glow', 'Inner glow')}
        </section>
        <details className="browser-agent-control__advanced" data-settings-preview-group="fine-tuning">
          <summary>Fine tuning</summary>
          {(!value.showCursor || !value.pointerTween) && <p className="settings-group-note">Cursor travel applies when the cursor and movement are on.</p>}
          {!value.clickRipple && <p className="settings-group-note">Ripple duration and radius apply when click ripples are on.</p>}
          {!value.glowEnabled ? <p className="settings-group-note">Glow settings apply when edge highlighting is on.</p>
            : value.glowAnimation === 'none' && <p className="settings-group-note">Glow cycle applies to animated edges.</p>}
          <div>{slider('pointerDurationMs', 'Cursor travel', ' ms')}{slider('clickDurationMs', 'Ripple duration', ' ms')}{slider('clickRadius', 'Ripple radius', ' px')}{slider('glowSoftness', 'Glow softness', ' px')}{slider('glowDurationMs', 'Glow cycle', ' ms')}{previewButton('fine-tuning', 'Fine tuning')}</div>
        </details>
        <Button type="button" className="browser-agent-control__reset" disabled={defaultsSelected} onClick={() => { for (const key of Object.keys(DEFAULT_BROWSER_AGENT_CONTROL) as (keyof BrowserAgentControlPreferences)[]) draft.setField(key, DEFAULT_BROWSER_AGENT_CONTROL[key]) }}>Reset draft to defaults</Button>
      </div>
      <BrowserAgentControlPreview preferences={value} active={active} dirty={draft.dirty} previewRef={preview.previewRef} returnAction={preview.returnAction} />
    </div>
    <SettingsSaveBar save={saveState} dirty={draft.dirty} resolution={draft} label="Save takeover feedback" onSave={() => void save()} />
  </div>
}
