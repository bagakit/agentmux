import { ComposerTextarea, Switch, TextInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useRef, useState } from 'react'
import { resolveUserProfile, USER_PROFILE_NAME_LIMIT, USER_PROFILE_ABOUT_LIMIT, validProfileAvatar, type UserProfile } from '@agentmux/host/mote-model'
import { Button } from '@agentmux/client-ui/components/Button'
import { MoteAvatarCrop } from '../MoteAvatarCrop'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { useSettingDraftRecord } from './use-setting-draft'
import './profile-settings.css'

const ThemeObjectUserIcon = semanticIconComponent('object.user')
const ThemeActionCaptureIcon = semanticIconComponent('action.capture')
const ThemeActionCancelIcon = semanticIconComponent('action.cancel')


export function ProfileSettingsPane({ profile, onSave }: {
  profile: UserProfile | undefined
  onSave: (value: UserProfile, expected: UserProfile) => Promise<void>
}) {
  const draft = useSettingDraftRecord(resolveUserProfile(profile))
  const value = draft.value, saveState = useSettingsSave()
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
        <div className="settings-profile__identity-heading"><h3 id="profile-identity-title">Your identity</h3><small>On this Mac</small></div>
        <label htmlFor="profile-display-name" data-settings-field="display-name">Display name</label>
        <TextInput id="profile-display-name" aria-label="Display name" aria-describedby="profile-display-name-hint" value={value.displayName} maxLength={USER_PROFILE_NAME_LIMIT}
          placeholder="Your name" autoComplete="nickname" onChange={event => draft.setField('displayName', event.currentTarget.value)} />
        <p id="profile-display-name-hint" className="settings-profile__identity-hint">Shown with your messages and shared context.</p>
        <input ref={upload} hidden type="file" accept="image/png,image/jpeg" aria-label="Choose profile photo"
          onChange={event => { void chooseImage(event.currentTarget.files?.[0]); event.currentTarget.value = '' }} />
      </div>
    </section>
    {source && <section className="settings-profile__crop" aria-label="Crop profile photo">
      <header><strong>Make it yours</strong><button type="button" className="icon-button" aria-label="Cancel photo crop" onClick={() => { imageRequest.current++; setSource(null); photoButton.current?.focus() }}><ThemeActionCancelIcon size={14} /></button></header>
      <p role="status">Choose “Use this photo” before saving to include the crop. You can save other changes separately.</p>
      <MoteAvatarCrop key={source} source={source} canvasRef={canvas} disabled={false} onReady={() => setReady(true)} onError={setImageError} />
      <Button type="button" disabled={!ready} onClick={useCrop}>Use this photo</Button>
    </section>}
    {imageError && <p className="settings-inline-error" role="alert">{imageError}</p>}
    <div className="settings-profile__details">
    <section className="settings-profile__context" data-settings-field="profile-about">
      <header><h3><label htmlFor="profile-about">About you &amp; how you work</label></h3><p id="profile-about-hint">Your work, experience and communication preferences.</p></header>
      <ComposerTextarea variant="compact" id="profile-about" aria-label="About you and how you work" aria-describedby="profile-about-hint" value={value.about} maxLength={USER_PROFILE_ABOUT_LIMIT}
        placeholder="For example: I build desktop apps. Prefer concise answers, concrete examples and clear tradeoffs."
        onValueChange={value => draft.setField('about', value)} />
      <div className="settings-profile__context-footer"><span>This is your context. Each Mote keeps its own role and instructions.</span><small>{value.about.length} / {USER_PROFILE_ABOUT_LIMIT}</small></div>
    </section>
    <section className="settings-profile__distribution">
      <label className="settings-profile__sharing" data-settings-field="profile-sharing">
        <Switch aria-label="Share with new agents" aria-describedby="profile-sharing-hint" checked={value.shareWithAgents} onChange={event => draft.setField('shareWithAgents', event.currentTarget.checked)} />
        <span><strong>Share with new agents</strong><small id="profile-sharing-hint">Include your saved name and About when a new Agent starts on this Mac. Existing conversations keep their context.</small></span>
      </label>
      <p className="settings-profile__note">Your photo stays in conversations. Sharing this introduction grants no access to your chats. Authorized Agents can also read your saved profile through the settings CLI.</p>
    </section>
    </div>
    <SettingsSaveBar save={saveState} dirty={draft.dirty} resolution={draft} onSave={() => void save()} />
  </div>
}
