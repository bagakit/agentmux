import { ConversationImageTemplates } from '../../../src/renderer/src/components/settings/ConversationImageTemplates'
import { useAppStore } from '../../../src/renderer/src/store'
import type { AppConfig } from '../../../src/shared/contracts'
import '../../../src/renderer/src/components/settings/conversation-settings.css'
import { createRoot } from 'react-dom/client'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { ConversationMessage } from '../../../../../packages/client-ui/src/components/ConversationMessage'
import { mountThemeRuntime, updateThemeSelection } from '../../../../../packages/client-ui/src/theme/runtime'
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
const labeledEdge = (direction: string, label: string) => [
  '```mermaid', 'flowchart ' + direction, '  A[Draft] -->|' + label + '| B[Publish]',
  '  linkStyle 0 stroke:#ff00ff,stroke-width:4px', '```'
].join('\n')
const timing = [
  '| 阶段 | 耗时 |', '| :--- | ---: |',
  '| 输入记录到原生接收 | 2.445 秒 |', '| 14 次前置工具调用 | 21.202 秒 |', '| 首轮及各轮间等待 | 66.853 秒 |',
  '| 发起回复到入队 | 1.900 秒 |', '| 合计 | 92.400 秒 |'
].join('\n')
const samples: Record<string,string> = { timing, table, code, diagram, combined: [code,diagram].join('\n\n'),
  horizontal: labeledEdge('LR', 'Approved'), vertical: labeledEdge('TD', '审核通过'),
  comparison: [
    '| 操作 | 应发送 | 实际发送 | macOS |',
    '| --- | --- | --- | --- |',
    '| 按上键 | `03 00` | `03` | 丢弃 |',
    '| 松开按键 | `00 00` | `00` | 丢弃 |',
    '| 同时按两个键 | `03 0B` | `03 0B` | 正常接收 |',
    '| 语音键 | 独立协议 | 正常 | 正常接收 |',
    '', '单键操作只发送了一个字节，两个键同时按下时发送完整。', '',
    '| 方案 | 可行性 |', '| --- | --- |',
    '| 官方 OTA 升级 | 可以检查，需要配对 Chromecast with Google TV |',
    '| 降级到已知正常的 26.2 | 未找到可靠的固件包和降级工具 |',
    '| 直接通过 Mac 刷写 | 未找到成熟方案 |',
    '| 软件兼容 | 值得继续，上游已有成功案例 |'
  ].join('\n'),
  wide: '| Left | Center | Right | Last field |\n| :--- | :---: | ---: | :--- |\n| Start | A cell with enough descriptive text to wrap and still preserve its final symbol Ω | 19,284 | 最后一列 |',
  long: ['```text', ...Array.from({length:75}, (_,i) => i === 74 ? 'final_line_75' : i === 3 ? 'extended_line_' + 'abcdefghijklmnop'.repeat(13) + '_right_edge' : 'line_' + (i+1)), '```'].join('\n') }
const heading = {table:'Publication schedule', comparison:'遥控器按键测试', code:'Print palette', diagram:'Review flow', combined:'发布流程'} as Record<string,string>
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
// Isolate the style input. ConfigOwner persistence and the full settings pane are exercised in the settings suite.
function settings(icon: 'qingzhuan' | 'classic' = 'qingzhuan') {
  const appearance = { ...useAppStore.getState().config?.appearance, appIcon: icon }
  useAppStore.setState({ config: { appearance } as AppConfig })
  root.render(<main className="conversation-settings"><ConversationImageTemplates active icon={icon}
    value={appearance.conversationImageTemplate} onChange={conversationImageTemplate => {
      useAppStore.setState({ config: { appearance: { ...appearance, conversationImageTemplate } } as AppConfig })
      settings(icon)
    }} /></main>)
}
const source = (kind: string) => samples[kind]!.split('\n').slice(1,-1).join('\n')
// In each two-node fixture the line passes through the middle of the label.
// Sample the decoded thumbnail, including the composited fill and SVG opacity.
function edgeInk(horizontal: boolean) {
  const image = document.querySelector<HTMLImageElement>('.md-diagram-image__thumb')!
  const canvas = document.createElement('canvas')
  const w = canvas.width = image.naturalWidth, h = canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(image, 0, 0)
  const pixels = ctx.getImageData(0, 0, w, h).data
  const ink = { before: 0, inside: 0, after: 0 }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 4 * (y * w + x)
    const along = horizontal ? x - w/2 : y - h/2
    const magenta = Math.min(pixels[i]!, pixels[i+2]!) - pixels[i+1]!
    // Outside the label only count saturated line pixels, ignoring the purple node borders.
    if (magenta < (Math.abs(along) < 7 ? 12 : 150)) continue
    if (Math.abs(along) < 7) ink.inside++
    else if (along < 0) ink.before++
    else ink.after++
  }
  return ink
}
Object.assign(window, { pngScene:{ show, settings, painted, updateThemeSelection, comparison: samples.comparison, source, edgeInk } })
show('table')
