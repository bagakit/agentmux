import { createRoot } from 'react-dom/client'
import { mountThemeRuntime } from '@agentmux/client-ui/theme'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { SettingsPanel } from '../../../src/renderer/src/components/SettingsPanel'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import { recoveryNames, recoveryObservations, reviewedRecoveryObservations } from './observations'
import '../../../src/renderer/src/styles/index.css'

const scenario = new URLSearchParams(location.search).get('scenario')
const activity = scenario === 'outcomes' ? reviewedRecoveryObservations() : recoveryObservations()
mountThemeRuntime(window, { appAppearance: scenario === 'light' ? 'light' : 'dark' })
api.hosts.recoveryActivity = async () => {
  if (scenario === 'unavailable') throw Error('Controlled Host outage')
  return { activity, since: activity.coveredFrom - 20_000 }
}
const config = await api.config.get()
const seed = useAppStore.getState().sessions.find(session => session.kind === 'agent')
useAppStore.setState({ config, loading: false, agentNames: recoveryNames, sessions: seed ? Object.entries(recoveryNames).map(([id, label]) => ({ ...seed, id, label, hostId: 'local' })) : [] })
createRoot(document.getElementById('root')!).render(
  <DesktopClientUiProvider><SettingsPanel onClose={() => {}} initialSection="continuity" /></DesktopClientUiProvider>
)
