import { createRoot } from 'react-dom/client'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import type { UserContextResultMap, UserContextParamsMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../../../src/shared/contracts'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { HumanContextSurface } from '../../../src/renderer/src/components/human-context/HumanContextSurface'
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
  ...((i === 1 || i === 2) && { parentId: 'message-0', threadId: 'discussion' }),
  ...(i === 3 && { hooks: [{ receiptId: 48, subscriptionId: 'launch-updates', at: now - 815000, event: 'group' as const, status: 'completed' as const }] }) })).reverse()
const details = { adapterId: 'feishu-cli', accountId: 'tenant:project-studio:research-team:desktop:ou_11111111111111111111111111111111',
  channelId: 'oc_design_123456789abcdef123456789abcdef' }
const savedSpan = { earliestAt: now - 1800000, latestAt: now - 600000 }
const design = { ...base, selfSenderId: 'ou_11111111111111111111111111111111', source: details, collectedAt: now, displayName: '设计共创 · Design studio',
  savedSpan: { earliestAt: events[0]!.at - 60000, latestAt: events[0]!.at } }
const original = { ...events[0]!, senderId: design.selfSenderId, text: '上周讨论的海报已经定稿，今晚可以看成品。', sequence: 4 }
const withheld = { ...original, retained: 'metadata' as const, text: '' }
const previous = [1, 2].map(index => ({ ...withheld, id: 'design-' + index,
  sequence: withheld.sequence - index, at: withheld.at - 30000 * index }))
let full = false
let imported = false
const rows: UserContextResultMap['context.sources']['sources'] = [
  { ...base, source, savedSpan, collectedAt: now, continuous: true, latest: events[0]!, displayName: 'Launch planning' },
  { ...base, source: { adapterId:'slack', accountId:'Workspace A', channelId:'C103' }, collectedAt: now, displayName: 'Research',
    latest: { ...events[0]!, text: 'Three interviews scheduled for Thursday', sequence: 5, at: now - 6200000 } },
  { ...design, retention: 'metadata', latest: withheld },
  { ...base, source: { ...account, adapterId:'feishu-docx', channelId:'DocRoadmap' }, collectedAt: now, displayName: 'Roadmap',
    retention: 'metadata', latest: { ...events[0]!, text: '', kind: 'document', sequence: 1, at: now - 86400000 } }
]
let collected = false
const other = { ...base, source: { ...account, channelId: 'oc_new' }, displayName: 'New conversation', collectedAt: null }
const second = { ...events[0]!, text: 'First import', sequence: 11, senderId: 'Leo' }
const newlySaved = { ...other, revision: 'v2', collectedAt: now, savedSpan: { earliestAt: second.at, latestAt: second.at } }
api.userContext.call = async <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => {
  calls.push(method)
  let data: unknown
  if (method === 'context.sources') {
    const sources = collected ? [{ ...newlySaved, latest: second }, ...rows] : rows
    const list = sources.map(row => row.source.channelId === details.channelId && full ?
      { ...design, latest: imported ? original : withheld, revision: imported ? 'v3' : 'v2' } : row)
    data = { sources: 'source' in input ? list.filter(item => item.source.channelId === input.source?.channelId) : list, next: null }
  }
  else if (method === 'context.history' && 'source' in input && input.source) data = { source: input.source, next: null,
    events: input.source.channelId === 'oc_launch' ? events : input.source.channelId === details.channelId ? [imported ? original : withheld, ...previous] : collected && input.source.channelId === 'oc_new' ? [second] : [] }
  else if (method === 'context.accounts' && 'adapterId' in input) {
    if (input.adapterId !== account.adapterId)
      return new Promise<UserContextResultMap[M]>(() => {})
    data = { adapterId: account.adapterId, accountIds: [], hasDefault: true, custom: false }
  } else if (method === 'context.account') data = account
  else if (method === 'context.connectors') data = { connectors: [{ adapterId: 'feishu', identity:'human', capabilities:['account','discover','history'] }] }
  else if (method === 'context.discover') data = { ...account, conversations:[{ channelId: 'oc_new', name:'New conversation' }], next:null }
  else if (method === 'context.source' && 'source' in input && input.source?.channelId === details.channelId) {
    if (!('retention' in input) || input.retention !== 'full' || !('expectedRevision' in input) || input.expectedRevision !== 'v1')
      throw Error('Expected review of the original metadata source')
    full = true
    data = { ...design, revision: 'v2' }
  } else if (method === 'context.collect' && 'source' in input && input.source?.channelId === details.channelId) {
    if (!full || !('range' in input) || !input.range || input.range.to - input.range.from !== 604800000 ||
      !('expectedRevision' in input) || input.expectedRevision !== 'v2') throw Error('Expected an explicit week using the new revision')
    imported = true
    data = { ...design, revision: 'v3', range: input.range, page: { received: 1, written: 1 } }
  } else if (method === 'context.source') data = other
  else if (method === 'context.collect') {
    collected = true
    data = { ...newlySaved, page: { received: 1, written: 1 } }
  } else throw Error('Unexpected operation ' + method)
  return structuredClone(data) as UserContextResultMap[M]
}
const proof = { calls, errors: [] as string[], reset() { calls.length = 0; collected = false; full = false; imported = false; render(++generation) },
  theme(appAppearance: 'light' | 'dark') { updateThemeSelection({ ...config.appearance, appAppearance }) } }
Object.assign(window, { inboxProof: proof })
window.addEventListener('error', event => proof.errors.push(event.message))
window.addEventListener('unhandledrejection', event => proof.errors.push(String(event.reason)))
const root = createRoot(document.getElementById('root')!)
let generation = 0
function unexpected(): never { throw Error('Unexpected navigation') }
function render(key: number) {
  root.render(<DesktopClientUiProvider>
    <SettingsNavigation.Provider value={{ open: unexpected, openToolkit: unexpected, openHost: unexpected, openChannel: unexpected,
      channelEntries: [], channelPresentation: unexpected, openMoteConnection: unexpected, chooseAgent: unexpected }}>
      <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
        <HumanContextSurface key={key} />
        <footer className="window-status-bar"><div className="window-status-bar__surface-switch"><SurfaceSwitch /></div></footer>
      </div>
    </SettingsNavigation.Provider>
  </DesktopClientUiProvider>)
}
render(generation)
