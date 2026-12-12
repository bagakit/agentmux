import { createRoot } from 'react-dom/client'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import type { UserContextResultMap, UserContextParamsMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../../../src/shared/contracts'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { SurfaceSwitch } from '../../../src/renderer/src/components/TopRowChrome'
import { SettingsNavigation } from '../../../src/renderer/src/components/SettingsNavigation'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import '../../../src/renderer/src/styles/index.css'

const config = await api.config.get()
useAppStore.setState({ config, sessions: [] })
mountThemeRuntime(window, config.appearance)
const calls: string[] = []
const account = { adapterId: 'feishu', accountId: 'ou_local' }
const source = { ...account, channelId: 'oc_launch' }
const base = { enabled: true, retention: 'full', revision: 'v1', issue: null, more: false, coverage: 'unknown', range: null } as const
const now = Date.now()
const texts = ['I added a second option for the launch date.', 'Do we have the final copy?', 'Yes, the copy is ready.',
  'The release is confirmed for Friday. Please keep the support team in the loop.', 'Thanks. I’ll update the release notes today.']
const events = texts.map((text, i) => ({ id: 'message-' + i, at: now - (6 - i) * 300000, sequence: i + 6, truncated: false,
  kind: 'text' as const, text, senderId: ['Maya', 'ou_local', 'Leo', 'Maya', 'ou_local'][i]!,
  ...(i === 3 && { hooks: [{ receiptId: 48, subscriptionId: 'launch-updates', at: now - 815000, event: 'group' as const, status: 'completed' as const }] }) })).reverse()
const rows: UserContextResultMap['context.sources']['sources'] = [
  { ...base, source, collectedAt: now, continuous: true, latest: events[0]!, displayName: 'Launch planning' },
  { ...base, source: { adapterId:'slack', accountId:'Workspace A', channelId:'C103' }, collectedAt: now, displayName: 'Research',
    latest: { ...events[0]!, text: 'Three interviews scheduled for Thursday', sequence: 5, at: now - 6200000 } },
  { ...base, source: { ...account, channelId:'oc_design' }, collectedAt: null, displayName: 'Design studio' },
  { ...base, source: { ...account, adapterId:'feishu-docx', channelId:'DocRoadmap' }, collectedAt: now, displayName: 'Roadmap',
    retention: 'metadata', latest: { ...events[0]!, text: '', kind: 'document', sequence: 1, at: now - 86400000 } }
]
let collected = false
const other = { ...base, source: { ...account, channelId: 'oc_new' }, displayName: 'New conversation', collectedAt: null }
const second = { ...events[0]!, text: 'First import', sequence: 11, senderId: 'Leo' }
api.userContext.call = async <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => {
  calls.push(method)
  let data: unknown
  if (method === 'context.sources') {
    const sources = collected ? [{ ...other, latest: second, collectedAt: now, revision: 'v2' }, ...rows] : rows
    data = { sources: 'source' in input ? sources.filter(item => item.source.channelId === input.source?.channelId) : sources, next: null }
  }
  else if (method === 'context.history' && 'source' in input && input.source) data = { source: input.source, next: null,
    events: input.source.channelId === 'oc_launch' ? events : collected && input.source.channelId === 'oc_new' ? [second] : [] }
  else if (method === 'context.accounts' && 'adapterId' in input) {
    if (input.adapterId !== account.adapterId)
      return new Promise<UserContextResultMap[M]>(() => {})
    data = { adapterId: account.adapterId, accountIds: [], hasDefault: true, custom: false }
  } else if (method === 'context.account') data = account
  else if (method === 'context.connectors') data = { connectors: [{ adapterId: 'feishu', identity:'human', capabilities:['account','discover','history'] }] }
  else if (method === 'context.discover') data = { ...account, conversations:[{ channelId: 'oc_new', name:'New conversation' }], next:null }
  else if (method === 'context.source') data = other
  else if (method === 'context.collect') {
    collected = true
    data = { ...other, collectedAt: now, revision:'v2', page: { received: 1, written: 1 } }
  } else throw Error('Unexpected operation ' + method)
  return structuredClone(data) as UserContextResultMap[M]
}
const proof = { calls, errors: [] as string[], reset() { calls.length = 0; collected = false },
  theme(appAppearance: 'light' | 'dark') { updateThemeSelection({ ...config.appearance, appAppearance }) } }
Object.assign(window, { inboxProof: proof })
window.addEventListener('error', event => proof.errors.push(event.message))
window.addEventListener('unhandledrejection', event => proof.errors.push(String(event.reason)))
createRoot(document.getElementById('root')!).render(<DesktopClientUiProvider>
  <SettingsNavigation.Provider value={{ open() { throw Error('Unexpected navigation') } } as React.ContextType<typeof SettingsNavigation>}>
    <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
      <footer className="window-status-bar"><div className="window-status-bar__surface-switch"><SurfaceSwitch /></div></footer>
    </div>
  </SettingsNavigation.Provider>
</DesktopClientUiProvider>)
