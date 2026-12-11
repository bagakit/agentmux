import { useId, type ReactNode } from 'react'
import capsuleArt from '@agentmux/client-ui/brand/illustrations/concepts/capsule-keepsake.png'
import goalsArt from '@agentmux/client-ui/brand/illustrations/concepts/goals-companions.png'
import spaceArt from '@agentmux/client-ui/brand/illustrations/concepts/space-workchamber.png'
import focusArt from '@agentmux/client-ui/brand/illustrations/concepts/focus-workframe.png'
import recallArt from '@agentmux/client-ui/brand/illustrations/concepts/recall-fold.png'
import './settings-concept-intro.css'

/** Read-only illustrations. Configuration and execution remain with each pane. */
export function RecallIntroduction({ children }: { children?: ReactNode }) {
  const titleId = useId()
  return <section className="settings-concept-intro settings-concept-intro--workview" data-concept="recall" aria-labelledby={titleId}>
    <div className="settings-concept-intro__copy">
      <h3 className="settings-concept-intro__title" id={titleId}>Return to a saved conversation</h3>
      <p className="settings-concept-intro__description">Save a Reading Point to a Note or today’s Daily. Its card links back to the original message.</p>
      {children}
    </div>
    <div className="settings-concept-intro__art" aria-hidden="true">
      <img src={recallArt} alt="" width="1536" height="1024" loading="lazy" decoding="async" draggable={false} />
    </div>
  </section>
}

export function SpaceIntroduction() {
  const titleId = useId()
  return <section className="settings-concept-intro settings-concept-intro--workview" data-concept="space" aria-labelledby={titleId}>
    <div className="settings-concept-intro__copy">
      <h3 className="settings-concept-intro__title" id={titleId}>Work from a project folder</h3>
      <p className="settings-concept-intro__description">Keep files, Git branches and Agents together as you switch tasks.</p>
    </div>
    <div className="settings-concept-intro__art" aria-hidden="true">
      <img src={spaceArt} alt="" width="1536" height="1024" loading="lazy" decoding="async" draggable={false} />
    </div>
  </section>
}

export function FocusIntroduction() {
  const titleId = useId()
  return <section className="settings-concept-intro settings-concept-intro--workview" data-concept="focus" aria-labelledby={titleId}>
    <div className="settings-concept-intro__copy">
      <h3 className="settings-concept-intro__title" id={titleId}>Find Agents waiting for you</h3>
      <p className="settings-concept-intro__description">Review requests alongside work in progress and jump back to the original session.</p>
    </div>
    <div className="settings-concept-intro__art" aria-hidden="true">
      <img src={focusArt} alt="" width="1254" height="1254" loading="lazy" decoding="async" draggable={false} />
    </div>
  </section>
}

export function CapsuleIntroduction() {
  const titleId = useId()
  return <section className="settings-concept-intro" data-concept="capsule" aria-labelledby={titleId}>
    <div className="settings-concept-intro__copy">
      <h3 className="settings-concept-intro__title" id={titleId}>Reuse a page an Agent built</h3>
      <p className="settings-concept-intro__description">Save a report or tool as a Capsule to open it again from your library.</p>
    </div>
    <div className="settings-concept-intro__art" aria-hidden="true">
      <img src={capsuleArt} alt="" width="1536" height="1024" draggable={false} />
    </div>
  </section>
}

export function GoalsIntroduction() {
  const titleId = useId()
  return <section className="settings-concept-intro" data-concept="goals" aria-labelledby={titleId}>
    <div className="settings-concept-intro__copy">
      <h3 className="settings-concept-intro__title" id={titleId}>Coordinate work with Agents</h3>
      <p className="settings-concept-intro__description">Choose a Supervisor, follow the work and review the results.</p>
    </div>
    <div className="settings-concept-intro__art" aria-hidden="true">
      <img src={goalsArt} alt="" width="1536" height="1024" draggable={false} />
    </div>
  </section>
}
