import { ComposerTextarea, Switch, TextInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useRef, useState } from 'react'
import { profileAgentContext, resolveUserProfile, USER_PROFILE_NAME_LIMIT, USER_PROFILE_ABOUT_LIMIT, validProfileAvatar, type UserProfile } from '@agentmux/host/mote-model'
import { Button } from '@agentmux/client-ui/components/Button'
import { MoteAvatarCrop } from '../MoteAvatarCrop'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { useSettingDraftRecord } from './use-setting-draft'
import navigatorArt from '@agentmux/client-ui/brand/illustrations/concepts/human-navigator.webp'
import type { SettingsPaneProps } from './settings-catalog'
import './profile-settings.css'

const ThemeObjectUserIcon = semanticIconComponent('object.user')
const ThemeActionCaptureIcon = semanticIconComponent('action.capture')
const ThemeActionCancelIcon = semanticIconComponent('action.cancel')
const sharingLabel = 'Share with new agents and Motes'

export function ProfileSettingsPane({ profile, onSave, onNavigate }: {
  onNavigate?: SettingsPaneProps['onNavigate']
  profile: UserProfile | undefined
  onSave: (value: UserProfile, expected: UserProfile) => Promise<void>
}) {
  const draft = useSettingDraftRecord(resolveUserProfile(profile))
  const value = draft.value, saveState = useSettingsSave()
  const introduction = profileAgentContext(value)
  const upload = useRef<HTMLInputElement>(null), canvas = useRef<HTMLCanvasElement>(null)
  const photoButton = useRef<HTMLButtonElement>(null)
  const imageRequest = useRef(0)
  useEffect(() => () => { imageRequest.current++ }, [])
  const [source, setSource] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [imageError, setImageError] = useState('')

  async function chooseImage(file: File | undefined): Promise<void> {
    const request = ++imageRequest.current
    setImageError('')
    if (!file) return
    if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 8 * 1024 * 1024) {
      setImageError('Choose a static PNG or JPEG image smaller than 8 MiB.')
      return
    }
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('The image could not be read. Choose it again.'))
        reader.readAsDataURL(file)
      })
      if (request === imageRequest.current) { setReady(false); setSource(data) }
    } catch (cause) { if (request === imageRequest.current) setImageError(cause instanceof Error ? cause.message : String(cause)) }
  }

  function useCrop(): void {
    if (!ready || !canvas.current) return
    // The existing bounded crop owns positioning. JPEG keeps the configuration and CLI value small.
    const avatar = canvas.current.toDataURL('image/jpeg', 0.85)
    if (!validProfileAvatar(avatar)) { setImageError('This crop could not be saved. Choose another image.'); return }
    draft.setField('avatar', avatar)
    setSource(null)
    photoButton.current?.focus()
  }

  async function save(): Promise<void> {
    const submitted = draft.beginSave()
    submitted.finish(await saveState.run(() => onSave(submitted.value, submitted.expected)))
  }

  return <div className="settings-pane-stack settings-profile" aria-label="About Me">
    <section className="settings-profile__identity" aria-labelledby="profile-identity-title">
      <div className="settings-profile__photo" data-settings-field="profile-photo">
        <div className="settings-profile__portrait" role="img" aria-label={value.displayName || 'Your avatar'}>
          {value.avatar ? <img src={value.avatar} alt="" /> : <><ThemeObjectUserIcon size={34} strokeWidth={1.5} aria-hidden="true" /><span className="settings-profile__portrait-label" aria-hidden="true">You</span></>}
        </div>
        <div className="settings-profile__image-actions">
          <Button ref={photoButton} type="button" onClick={() => upload.current?.click()}><ThemeActionCaptureIcon size={13} aria-hidden="true" /> Change photo</Button>
          {value.avatar && <Button type="button" onClick={() => draft.setField('avatar', '')}>Remove photo</Button>}
        </div>
      </div>
      <div className="settings-profile__identity-text">
        <h3 id="profile-identity-title">Conversation profile</h3>
        <label htmlFor="profile-display-name" data-settings-field="display-name">Display name</label>
        <TextInput id="profile-display-name" aria-label="Display name" aria-describedby="profile-display-name-hint" value={value.displayName} maxLength={USER_PROFILE_NAME_LIMIT}
          placeholder="Your name" autoComplete="nickname" onChange={event => draft.setField('displayName', event.currentTarget.value)} />
        <p id="profile-display-name-hint" className="settings-profile__identity-hint">Your name and photo can be shown with your messages even when sharing is off.</p>
        <input ref={upload} hidden type="file" accept="image/png,image/jpeg" aria-label="Choose profile photo"
          onChange={event => { void chooseImage(event.currentTarget.files?.[0]); event.currentTarget.value = '' }} />
      </div>
      <img className="settings-profile__navigator" src={navigatorArt} alt="" draggable={false} />
    </section>
    {source && <section className="settings-profile__crop" aria-label="Crop profile photo">
      <header><strong>Make it yours</strong><button type="button" className="icon-button" aria-label="Cancel photo crop" onClick={() => { imageRequest.current++; setSource(null); photoButton.current?.focus() }}><ThemeActionCancelIcon size={14} /></button></header>
      <p role="status">Choose “Use this photo” before saving to include the crop. You can save other changes separately.</p>
      <MoteAvatarCrop key={source} source={source} canvasRef={canvas} disabled={false} onReady={() => setReady(true)} onError={setImageError} />
      <Button type="button" disabled={!ready} onClick={useCrop}>Use this photo</Button>
    </section>}
    {imageError && <p className="settings-inline-error" role="alert">{imageError}</p>}
    <section className="settings-profile__context" data-settings-field="profile-about">
      <header>
        <h3><label htmlFor="profile-about">Your introduction</label></h3>
        <small>{value.about.length} / {USER_PROFILE_ABOUT_LIMIT}</small>
      </header>
      <p id="profile-about-hint">Describe your work and communication preferences. Each Mote keeps its own instructions.</p>
      <ComposerTextarea variant="compact" id="profile-about" aria-label="About you and how you work" aria-describedby="profile-about-hint" value={value.about} maxLength={USER_PROFILE_ABOUT_LIMIT}
        placeholder="I build desktop apps. I prefer short answers with concrete examples."
        onValueChange={value => draft.setField('about', value)} />
    </section>
    <section className="settings-profile__distribution">
      <label className="settings-profile__sharing" data-settings-field="profile-sharing">
        <span>
          <strong>{sharingLabel}</strong>
          <small id="profile-sharing-hint">New agents get a snapshot of your saved name and introduction at launch.</small>
          <small id="profile-sharing-main">A Mote’s current private Main can look up the latest saved text through any enabled subscription, including metadata-only and history-only subscriptions.</small>
        </span>
        <Switch aria-label={sharingLabel} aria-describedby="profile-sharing-hint profile-sharing-main profile-sharing-off"
          checked={value.shareWithAgents} onChange={event => draft.setField('shareWithAgents', event.currentTarget.checked)} />
      </label>
      {introduction ? <details className="settings-profile__preview">
        <summary>{draft.dirty ? 'Preview launch snapshot after saving' : 'Preview launch snapshot'}</summary>
        <pre>{introduction}</pre>
      </details> : value.shareWithAgents && <p role="status">Add a name or introduction to include it at startup.</p>}
      <p id="profile-sharing-off" className="settings-profile__note">Saving with sharing off stops new snapshots and leaves Main lookups empty. Existing conversations keep their copies. Agents with settings access can still read your profile through the CLI.</p>
    </section>
    {onNavigate && <section className="settings-profile__conversations" aria-labelledby="profile-conversations-title">
      <h3 id="profile-conversations-title">Human Context</h3>
      <p>Sharing your introduction gives no access to chats. Manage collection and access separately.</p>
      <div>
        <Button onClick={() => onNavigate('context-sources')}>Sources</Button>
        <Button onClick={() => onNavigate('context-sharing')}>Sharing Overview</Button>
        <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
      </div>
    </section>}
    <SettingsSaveBar save={saveState} dirty={draft.dirty} resolution={draft} onSave={() => void save()} />
  </div>
}
