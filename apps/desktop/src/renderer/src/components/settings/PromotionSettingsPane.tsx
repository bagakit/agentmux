import { Switch } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import promotionArt from '@agentmux/client-ui/brand/illustrations/concepts/promotion-identity.png'
import { requestPmoTeamsTopicFloatingOpen } from '../../lib/pmo-teams-topic-floating'
import type { SettingsPaneProps } from './settings-catalog'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { useSettingDraft } from './use-setting-draft'
import { saveConfigSlice } from './save-config-slice'
import { TopicDirectoryAction } from './TopicDirectorySettingsPane'
import './settings-concept-intro.css'
import './settings-promotion.css'

const Forward = semanticIconComponent('navigation.forward')
const PromotionMark = semanticIconComponent('object.promotion')

function PromotionSettings({ config }: Pick<SettingsPaneProps, 'config'>) {
  const saved = config.promotion?.enabled ?? true
  const draft = useSettingDraft(saved), save = useSettingsSave()
  async function commit(): Promise<void> {
    const submitted = draft.beginSave()
    submitted.finish(await save.run(async () => {
      await saveConfigSlice((current, enabled: boolean) => ({ ...current, promotion: { ...current.promotion, enabled } }), submitted.value, submitted.expected)
    }))
  }
  return <section className="settings-group settings-promotion-policy" data-settings-field="promotion.enabled">
    <header><span>New promotions</span><small>Saved: {saved ? 'Allowed' : 'Off'}</small></header>
    <label className="settings-promotion-policy__toggle">
      <span><strong>Allow promotion</strong><small>Allow Topics to become Motes and Agents to continue work in a Mote.</small></span>
      <Switch aria-label="Allow promotion" checked={draft.value} onChange={event => draft.setValue(event.target.checked)} />
    </label>
    <p className="settings-workflows__note">Turning this off prevents new promotions. Existing Motes and unfinished operations remain available, and Agents keep working.</p>
    <SettingsSaveBar save={save} dirty={draft.dirty} resolution={draft} label="Save Promotion settings" onSave={() => void commit()} />
  </section>
}

function PromotionPath({ from, to, action, result }: { from: string; to: string; action: string; result: string }) {
  return <div className="promotion-path">
    <dt><span className="promotion-path__route">{from} <Forward size={12} aria-hidden="true" /> <span className="promotion-path__spoken">to </span>{to}</span><strong>{action}</strong></dt>
    <dd>{result}</dd>
  </div>
}

export function PromotionSettingsPane({ config, onClose }: Pick<SettingsPaneProps, 'config' | 'onClose'>) {
  return <div className="settings-pane-stack promotion-settings">
    <section className="settings-concept-intro promotion-settings__intro" aria-label="Promotion">
      <div className="settings-concept-intro__copy">
        <PromotionMark className="promotion-settings__mark" size={19} aria-hidden="true" />
        <h3 className="settings-concept-intro__title">Give ongoing work a home.</h3>
        <p className="settings-concept-intro__description">Make a Topic a lasting collaborator, or carry an Agent’s work into a Mote.</p>
      </div>
      <div className="settings-concept-intro__art" aria-hidden="true"><img src={promotionArt} alt="" loading="lazy" decoding="async" draggable={false} /></div>
    </section>
    <PromotionSettings config={config} />
    <section className="settings-group promotion-settings__routes" aria-labelledby="promotion-routes-title">
      <h3 id="promotion-routes-title">Ways work continues</h3>
      <section data-settings-field="topic-directory" aria-label="Topic → Mote">
        <dl>
          <PromotionPath from="Topic" to="Mote" action="Promote the Topic"
            result="The Topic gains a persistent Mote identity. Its Agents, conversations, files and knowledge carry forward." />
        </dl>
      </section>
      <section data-settings-field="agent-promotion" aria-label="Agent → Mote">
        <dl>
          <PromotionPath from="Agent" to="Existing Mote" action="Continue in a Mote"
            result="A new Agent takes over the original work in a Thread. The Mote keeps its current Main." />
          <PromotionPath from="Agent" to="New Mote" action="Create a Mote"
            result="Create a Mote and give it its first Main. The Agent receives an initial task to organize the Mote’s files and context." />
        </dl>
      </section>
      <section data-settings-field="agent-transfer" aria-label="Continue work through Takeover">
        <dl>
          <PromotionPath from="Mote" to="Project" action="Handson"
            result="An Agent in the Project takes over the work. The original Mote and its Main remain available." />
          <PromotionPath from="Project or Mote" to="Another of the same kind" action="Transfer"
            result="Across two Projects or two Motes, a new Agent continues at the chosen destination." />
        </dl>
        <p className="promotion-settings__continuity">For Agent Takeover, the original session, location, membership and Main remain.</p>
      </section>
    </section>
    <section className="settings-group promotion-settings__links" data-settings-field="mote-configuration">
      <header><span>Directories and configuration</span></header>
      <div><TopicDirectoryAction config={config} onClose={onClose} />
        <button type="button" className="small-button" data-open-mote-club onClick={() => { onClose(); requestPmoTeamsTopicFloatingOpen() }}>Open Motes</button>
      </div>
      <p className="settings-workflows__note">In Motes, use Profile for identity and connections, or Quick mode for Main, Executor and maintenance.</p>
    </section>
  </div>
}
