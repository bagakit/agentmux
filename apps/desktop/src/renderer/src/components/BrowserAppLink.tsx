import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { BrowserSnapshot } from '../../../shared/contracts'
import { api } from '../lib/api'

type Prompt = NonNullable<BrowserSnapshot['appLinkPrompt']>

/** Each presentation starts with a one-time choice for this exact question. */
function AppLinkQuestion({ browserId, prompt }: { browserId: string; prompt: Prompt }) {
  const [remember, setRemember] = useState(false)
  const [answering, setAnswering] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState(false)
  // Show invisible direction and line controls in URI notation. Main retains the exact target.
  const displayedUrl = prompt.url.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, encodeURIComponent)
  async function answer(allow: boolean) {
    if (answering) return
    setAnswering(true)
    setUnconfirmed(false)
    try {
      // Main publishes the decision and each later result through Browser events.
      // Its earlier IPC snapshot could overwrite a newer notice or question.
      await api.browser.answerAppLink(browserId, prompt.requestId, allow, remember)
    } catch {
      setUnconfirmed(true)
    } finally {
      setAnswering(false)
    }
  }
  return <div className="browser-app-link-prompt">
    <div className="browser-app-link-prompt__target">
      <strong><SemanticIcon name="action.open-external" size={14} aria-hidden="true" />
        {prompt.scheme === 'amux' ? 'Open this object in AgentMux?' : 'Open in another app?'}</strong>
      <code dir="ltr" tabIndex={0} className="browser-app-link-prompt__url">{displayedUrl}</code>
    </div>
    <div className="browser-app-link-prompt__actions">
      <label><input type="checkbox" checked={remember} disabled={answering} onChange={event => setRemember(event.target.checked)} />
        <span>Remember for all <bdi>{prompt.scheme}:</bdi> links across sites</span></label>
      <div className="browser-app-link-prompt__choices">
        <Button type="button" disabled={answering} onClick={() => void answer(false)}>{remember ? 'Block' : 'Not now'}</Button>
        <Button type="button" disabled={answering} variant="primary" onClick={() => void answer(true)}>{remember ? 'Allow' : 'Open'}</Button>
      </div>
    </div>
    {unconfirmed ? <span role="status">Your answer could not be confirmed. Check the destination and review this link before trying again.</span> : null}
  </div>
}

function AppLinkResult({ message }: { message: string }) {
  const [expanded, setExpanded] = useState(true)
  const label = expanded ? 'Collapse app link details' : 'Show app link details'
  return <div className="browser-app-link-notice">
    <SemanticIcon name="status.info" size={14} aria-hidden="true" />
    <span role="status">{expanded ? message : 'App link details'}</span>
    <button type="button" className="icon-button" aria-expanded={expanded} aria-label={label} title={label}
      onClick={() => setExpanded(!expanded)}><SemanticIcon name={expanded ? 'navigation.up' : 'navigation.down'} size={14} /></button>
  </div>
}

export function BrowserAppLink({ browserId, prompt, notice }: {
  browserId: string; prompt: Prompt | null; notice: BrowserSnapshot['appLinkNotice']
}) {
  if (!prompt && !notice) return null
  return <aside className="browser-app-link" aria-label="App link">
    {prompt ? <AppLinkQuestion key={prompt.requestId} browserId={browserId} prompt={prompt} /> : null}
    {notice ? <AppLinkResult key={JSON.stringify([notice.requestId, notice.message])} message={notice.message} /> : null}
  </aside>
}
