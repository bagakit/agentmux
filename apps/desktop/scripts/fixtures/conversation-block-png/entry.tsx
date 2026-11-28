import { createRoot } from 'react-dom/client'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { ConversationMessage } from '../../../../../packages/client-ui/src/components/ConversationMessage'
import { mountThemeRuntime } from '../../../../../packages/client-ui/src/theme/runtime'
import '../../../src/renderer/src/styles/index.css'
import './scene.css'

const table = `| Pipeline stage | Source | Retention | Status |
| :--- | :--- | ---: | :--- |
| Capture | Original bytes | 30 days | Verified |
| Normalize | Session events | 14 days | Verified |
| Publish | Reviewed output | 90 days | Ready for review |
| Archive | Snapshot + index | 365 days | Complete |`
const code = [
  '```typescript',
  'type Palette = Readonly<{ paper: string; ink: string; accent: string }>',
  '',
  'export function printTheme(dark: boolean): Palette {',
  "  const paper = dark ? '#1e2926' : '#fafbf6'",
  "  const ink = dark ? '#f5f7f1' : '#23332e'",
  '',
  '  return {',
  '    paper,',
  '    ink,',
  "    accent: dark ? '#a6d9c5' : '#236c57',",
  '  }',
  '}',
  '```'
].join('\n')
const diagram = [
  '```mermaid', 'flowchart LR',
  '  A([Draft]) --> B{Reviewed?}', '  B -->|Yes| C[Publish]', '  B -->|Revise| D[Edit source]', '  D --> B',
  '  classDef stage fill:#e7f1e9,stroke:#497361,color:#233e32;',
  '  classDef check fill:#f9eed7,stroke:#967942,color:#514022;',
  '  classDef output fill:#d9e9e8,stroke:#4c7370,color:#244442;',
  '  class A,D stage;', '  class B check;', '  class C output;', '```'
].join('\n')
const samples: Record<string,string> = { table, code, diagram,
  wide: '| Left | Center | Right | Last field |\n| :--- | :---: | ---: | :--- |\n| Start | A cell with enough descriptive text to wrap and still preserve its final symbol Ω | 19,284 | 最后一列 |',
  long: ['```text', ...Array.from({length:75}, (_,i) => i === 74 ? 'final_line_75' : i === 3 ? 'extended_line_' + 'abcdefghijklmnop'.repeat(13) + '_right_edge' : 'line_' + (i+1)), '```'].join('\n') }
const heading = {table:'Publication schedule', code:'Print palette', diagram:'Review flow'} as Record<string,string>
const root = createRoot(document.getElementById('root')!)
mountThemeRuntime(window, { appAppearance: 'light' })
const painted: {text:string;x:number;y:number}[] = [], fillText = CanvasRenderingContext2D.prototype.fillText
CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
  if (!this.canvas.isConnected) painted.push({text,x,y})
  fillText.call(this, text, x, y, ...rest)
}
function show(kind: string, unrelated = 0) {
  root.render(<DesktopClientUiProvider><main><ConversationMessage messageId="block-original" conversationSessionId="reader-session" executionHostId="local"
    speaker={{ role:'agent', id:'reader-session' }} content={'### ' + (heading[kind] ?? 'Sizing check') + '\n\n' + samples[kind]} active />
    {Array.from({length:unrelated}, (_,i) => <ConversationMessage key={i} messageId={'unrelated-' + i} conversationSessionId="reader-session" executionHostId="local"
      speaker={{role:'agent', id:'reader-session'}} content={'Other message ' + i + '\n\n| Item | Result |\n| --- | --- |\n| Other | Ready |'} />)}
  </main></DesktopClientUiProvider>)
}
Object.assign(window, { pngScene:{ show, painted } })
show('table')
