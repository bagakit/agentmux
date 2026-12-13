import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useContext, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@agentmux/client-ui/components/Button'
import { useAppStore } from '../store'
import type { SurveyProfileBindingReceipt } from '../lib/survey-profile-binding'
import type { AgentMuxBrowserControl } from '@agentmux/core'
import { useBrowserProfiles } from '../lib/browser-profiles'
import * as Menu from './HoverDropdownMenu'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { ProfileMark } from './ProfileMark'
import { SettingsNavigation } from './SettingsNavigation'
import { ServiceWindowNotice } from './ServiceWindowNotice'

const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')
const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')

/**
 * The Profile this Browser uses, in its toolbar. Shown only when there is a choice to tell apart.
 * Switching is the person's action: it needs human control and reloads the page into the other
 * Profile, so an Agent-held Browser lists Profiles but cannot switch. The new mark shows at once,
 * the old page stays until the new one commits, and a failure returns to the original Profile.
 */
export function BrowserProfileChip({ browserId, regionId, profileId, control, noticeHost }: {
  browserId: string
  regionId: string
  profileId: string | null
  control: AgentMuxBrowserControl | undefined
  noticeHost: HTMLElement | null
}) {
  const list = useBrowserProfiles()
  const settings = useContext(SettingsNavigation)
  const operation = useRef(0)
  const [registration, setRegistration] = useState<SurveyProfileBindingReceipt | null>(null)
  const [repairing, setRepairing] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [failure, setFailure] = useState<{ target: string; message: string } | null>(null)
  const profiles = list.profiles ?? []
  const labelCounts = new Map<string, number>()
  for (const profile of profiles) labelCounts.set(profile.label, (labelCounts.get(profile.label) ?? 0) + 1)
  const label = (profile: (typeof profiles)[number]) => profile.label + ((labelCounts.get(profile.label) ?? 0) > 1 ? ` · ${profile.id.slice(0, 6)}` : '')
  const agentHolds = control?.owner === 'agent'
  const switchTo = async (target: string) => {
    // Main also accepts the current Profile to cancel an uncommitted candidate.
    if (agentHolds || target === (pending ?? profileId)) return
    const token = ++operation.current
    setPending(target); setFailure(null); setRegistration(null)
    try {
      const receipt = await useAppStore.getState().switchBrowserProfileForSurvey({ regionId, browserId }, target)
      if (operation.current === token && receipt.admission.issues.length) setRegistration(receipt)
    } catch (cause) { if (operation.current === token) setFailure({ target, message: presentError(cause) }) }
    finally { if (operation.current === token) setPending(null) }
  }
  function identityChip() {
    if (profileId === null) return null
    // Directory visibility only controls this identity picker, never a retained
    // operation's service notice or its metadata-only recovery action.
    if (list.profiles ? profiles.length < 2 : !list.error) return null
    const current = profiles.find(profile => profile.id === profileId)
    const shown = pending ? profiles.find(profile => profile.id === pending) : current
    if (!shown) return <span className="browser-profile-chip browser-profile-chip--unknown" role="status" aria-label="Profile unknown"
      title={list.error ? `Profile unknown: ${list.error}` : "This Browser's Profile is not in the current list."}>
      <ThemeStatusUnknownIcon size={14} aria-hidden="true" /><span>Profile unknown</span>
    </span>
    const status = pending ? `Switching to ${label(shown)}… Current Profile: ${current ? label(current) : 'unknown'}` : `Profile: ${label(shown)}`
    return (
      <Menu.Root>
        <Menu.Trigger asChild>
          <button type="button" className="browser-profile-chip" data-pending={pending ? '' : undefined}
            aria-label={status} title={`${status}\n${shown.id}`}>
            <ProfileMark profile={shown} />
            <span>{label(shown)}</span>
            {pending ? <ThemeStatusLoadingIcon animation="spin" size={11} /> : <ThemeNavigationDisclosureIcon size={11} />}
          </button>
        </Menu.Trigger>
        <DocumentOverlayPortal component={Menu.Portal}>
          <Menu.Content className="tab-context-menu browser-profile-switcher" align="start" collisionPadding={8}>
            {profiles.map(profile => (
              <Menu.Item key={profile.id} data-profile-id={profile.id} className="tab-context-menu__item" disabled={agentHolds || profile.id === pending}
                title={agentHolds ? 'Take control to switch Profile' : profile.id === pending ? 'Switching…' : undefined}
                onSelect={() => void switchTo(profile.id)}>
                <ProfileMark profile={profile} />
                <span title={profile.id}>{label(profile)}</span>
                {profile.id === pending ? <small>Switching…</small> : null}
                {profile.id === profileId ? <ThemeStatusSelectedIcon size={13} aria-label="Current" /> : profile.isDefault ? <small>Default</small> : null}
              </Menu.Item>
            ))}
            {agentHolds ? <Menu.Label className="tab-context-menu__hint">An Agent controls this page. Take control to switch Profile.</Menu.Label>
              : <Menu.Label className="tab-context-menu__hint">Switching reloads this page in the other Profile.</Menu.Label>}
            {settings ? <>
              <Menu.Separator className="tab-context-menu__separator" />
              <Menu.Item className="tab-context-menu__item tab-context-menu__item--quiet" onSelect={() => settings.open('browser-profiles')}>
                <span>Manage Browser Profiles…</span>
              </Menu.Item>
            </> : null}
          </Menu.Content>
        </DocumentOverlayPortal>
      </Menu.Root>
    )
  }
  const superseded = registration?.admission.issues.some(issue => issue.code === 'SURVEY_PAGE_MEMBERSHIP_SUPERSEDED')
  const registrationNotice = registration ? <div data-survey-profile-registration={browserId}>
    <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
      step: 'Survey registration unconfirmed',
      mode: registration.switchOutcome === 'unconfirmed' ? 'Switch reply unconfirmed' : 'Environment changed',
      restore: registration.admission.issues.map(issue => `${issue.message} ${issue.recovery}`).join('\n')
    } }} summary={{
      step: superseded ? 'Later Survey choice kept' : 'Survey save unconfirmed',
      mode: registration.switchOutcome === 'unconfirmed' ? 'Switch reply unconfirmed' : 'Environment changed',
      restore: superseded ? 'The original page stays available. Its withdrawn reference is not added again.' : 'The page is available. Check only its original binding and Survey reference.'
    }} actions={!superseded ? <Button type="button" disabled={repairing} onClick={() => {
      const original = registration
      setRepairing(true)
      void useAppStore.getState().repairSurveyProfileAdmission(original).then(receipt => {
        setRegistration(current => current !== original ? current : receipt.admission.issues.length ? receipt : null)
      }).finally(() => setRepairing(false))
    }}>{repairing ? 'Saving Survey reference…' : 'Retry Survey registration'}</Button> : null} />
  </div> : null
  return (
    <>
      {identityChip()}
      {noticeHost ? createPortal(registrationNotice, noticeHost) : null}
      {failure ? <span className="browser-profile-chip__failure" role="status" title={failure.message}>
        Couldn’t switch · <button type="button" disabled={agentHolds} title={agentHolds ? 'Take control to switch Profile' : undefined} onClick={() => void switchTo(failure.target)}>Retry</button>
        <button type="button" className="icon-button" aria-label="Dismiss" onClick={() => setFailure(null)}><SemanticIcon name="action.close" size={12} /></button>
      </span> : null}
    </>
  )
}
