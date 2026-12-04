import { useEffect, useRef, useState } from 'react'
import { InlineRenameField } from '@agentmux/client-ui/components/InlineRenameField'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { APP_APPEARANCE_IDS, type AppAppearanceId } from '../../../shared/contracts'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { WorkflowCard, WorkflowDock, WorkflowToolRow } from './workflow'
import { ObservedProcessDock } from '@agentmux/client-ui/components/WorkflowObservation'
import { ObservationSurfaceGallery } from './ObservationSurfaceGallery'
import { ConversationReceiptGallery } from './ConversationReceiptGallery'
import {
  completedWorkflow,
  failedWorkflow,
  killedWorkflow,
  largeWorkflow,
  legacyDaemonWorkflow,
  pausedWorkflow,
  runningWorkflow
} from './workflow/fixtures'

const ThemeFileTextIcon = semanticIconComponent('file.text')
const ThemeActionEditIcon = semanticIconComponent('action.edit')


const APPEARANCE_LABELS = { light: '浅色', dark: '深色', system: '跟随系统' } satisfies Record<AppAppearanceId, string>

function RecordedDockExample() {
  const [pinned, setPinned] = useState(true)
  return <>
    <button type="button" className="wf-gallery__pin" disabled={pinned} onClick={() => setPinned(true)}>固定示例记录组</button>
    {pinned ? <ObservedProcessDock title="已固定过程" source="静态组件示例 · 已加载记录组"
      summary={<><span>执行过程</span><span>3 条已加载记录</span><span>状态未记录</span></>}
      onClose={() => setPinned(false)} /> : null}
  </>
}

function InlineRenameExample() {
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [name, setName] = useState('README.md'), [value, setValue] = useState(name)
  const [editing, setEditing] = useState(false), [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const begin = () => { setValue(name); setError(null); setEditing(true) }
  return <div className="wf-gallery__rename-example">
    <div className="wf-gallery__rename-row">
      <ThemeFileTextIcon size={14} />
      {editing ? <InlineRenameField label="Rename example file" value={value} pending={pending} error={error} invalid={error !== null}
        selectionEnd={name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length}
        onValueChange={next => { setValue(next); setError(null) }}
        onCancel={() => { setEditing(false); setError(null) }}
        onCommit={async next => {
          setPending(true)
          await new Promise(resolve => setTimeout(resolve, 180))
          if (!mounted.current) return
          setPending(false)
          if (!next.trim() || next.includes('/') || next.includes('\\')) { setError('Enter a file name without a path.'); return }
          if (next.trim() === 'package.json') { setError('A file named package.json already exists.'); return }
          setName(next.trim()); setEditing(false)
        }} />
        : <button className="wf-gallery__rename-name" onClick={begin} onDoubleClick={begin} onKeyDown={event => {
          if (event.key === 'F2') { event.preventDefault(); begin() }
        }}>{name}<ThemeActionEditIcon size={12} /></button>}
    </div>
    <p>同一原位改名组件。Enter 保存，Esc 取消；输入 package.json 可体验冲突恢复。示例不会改动磁盘。</p>
  </div>
}

export function WorkflowComponentGallery() {
  const [theme, setTheme] = useState<AppAppearanceId>('dark')
  const [previewWidth, setPreviewWidth] = useState('fit')
  const [boundaries, setBoundaries] = useState(false)
  useEffect(() => mountThemeRuntime(), [])
  useEffect(() => { updateThemeSelection({ appAppearance: theme }) }, [theme])
  return (
    <main className="wf-gallery" data-workbench-reading-scroll>
      <header className="wf-gallery__bar">
        <div className="wf-gallery__brand">Workflow 时间线组件 <span>· reusable gallery</span></div>
        <div className="wf-gallery__theme" role="group" aria-label="主题切换">
          {APP_APPEARANCE_IDS.map((mode) => (
            <button key={mode} type="button" aria-pressed={theme === mode} onClick={() => setTheme(mode)}>
              {APPEARANCE_LABELS[mode]}
            </button>
          ))}
        </div>
      </header>
      <div className="wf-gallery__inspect" role="group" aria-label="Inspect components">
        <label><input type="checkbox" checked={boundaries} onChange={event => setBoundaries(event.target.checked)} />Show boundaries</label>
        <label>Preview width<select aria-label="Preview width" value={previewWidth} onChange={event => setPreviewWidth(event.target.value)}>
          <option value="fit">Auto</option><option value="640">640 px</option><option value="390">390 px</option><option value="320">320 px</option>
        </select></label>
        <button type="button" onClick={() => { setPreviewWidth('fit'); setBoundaries(false) }}>Reset preview</button>
      </div>
      <div className="wf-gallery__examples" data-inspect-bounds={boundaries} style={{ width: previewWidth === 'fit' ? undefined : `${previewWidth}px` }}>
      <section className="wf-gallery__intro">
        <div className="wf-gallery__intro-mark"><SemanticIcon name="object.workflow" size={18} /></div>
        <h1>对话与 Workflow 表面组件</h1>
        <p>先看正式对话共用的记录组件。下方完整 Workflow 的阶段与进度使用静态示例，不代表真实对话已具备这些执行事实。</p>
      </section>
      <nav className="wf-gallery__map" aria-label="Gallery 内容导航">
        <a href="#send-receipts"><SemanticIcon name="action.send" />发送回执对照</a>
        <a href="#existing-surfaces"><SemanticIcon name="object.conversation" />正式对话组件</a>
        <a href="#workflow-context"><SemanticIcon name="object.context" />上下文</a>
        <a href="#workflow-states"><SemanticIcon name="status.completed" />终态与恢复</a>
        <a href="#workflow-scale"><SemanticIcon name="object.workflow" />规模与降级</a>
        <a href="#workflow-dock"><SemanticIcon name="layout.dock" />输入框上方 dock</a>
        <a href="#composer-details"><SemanticIcon name="object.composer-details" />Composer 细节</a>
        <a href="#inline-rename"><ThemeActionEditIcon size={13} />原位改名</a>
      </nav>
      <ConversationReceiptGallery />
      <div id="existing-surfaces"><ObservationSurfaceGallery /></div>
      <section id="workflow-context" className="wf-gallery__section">
        <p className="wf-gallery__caption"><SemanticIcon name="object.context" /><b>A · 完整 Workflow 静态示例</b><span>示范阶段与 Agent 进度的呈现；真实对话保留原记录已有的事实。</span></p>
        <div className="wf-gallery__timeline">
          <div className="wf-gallery__message">我先看一下事件定义，然后跑一轮 review。</div>
          <WorkflowToolRow title="Read docs/events.md" workflowName="review-changes" status="running" duration="0m 18s" notice="" />
          <WorkflowToolRow title="Bash git status" workflowName="review-changes" status="completed" duration="0m 03s" notice="" />
          <WorkflowCard workflow={runningWorkflow} />
          <WorkflowToolRow title="Read app/web/src/lib/run-workflow-summary.ts" workflowName="review-changes" status="completed" duration="0m 02s" notice="" />
        </div>
      </section>
      <section id="workflow-states" className="wf-gallery__section">
        <p className="wf-gallery__caption"><SemanticIcon name="status.completed" /><b>B · 终态与恢复</b><span>终态默认收成摘要，失败项保留可见状态。</span></p>
        <div className="wf-gallery__stack">
          <WorkflowCard workflow={completedWorkflow} defaultExpanded={false} />
          <WorkflowCard workflow={failedWorkflow} />
          <WorkflowCard workflow={killedWorkflow} defaultExpanded={false} />
          <WorkflowCard workflow={pausedWorkflow} defaultExpanded={false} />
        </div>
      </section>
      <section id="workflow-scale" className="wf-gallery__section">
        <p className="wf-gallery__caption"><SemanticIcon name="object.workflow" /><b>C · 规模与旧 daemon</b><span>超过 8 个 Agent 自动分栏，安静尾部可反复收起；没有阶段事实就退化成普通 tool 行。</span></p>
        <div className="wf-gallery__stack">
          <WorkflowCard workflow={largeWorkflow} />
          <WorkflowToolRow title="Bash npm --prefix app/web run build" workflowName={legacyDaemonWorkflow.name} status="running" duration={legacyDaemonWorkflow.duration} notice={legacyDaemonWorkflow.legacyNotice ?? ''} />
        </div>
      </section>
      <section id="workflow-dock" className="wf-gallery__section">
        <p className="wf-gallery__caption"><SemanticIcon name="layout.dock" /><b>D · 输入框上方 dock</b><span>同一 WorkflowCard 的 dock 密度变体，内部滚动不复制状态。</span></p>
        <WorkflowDock workflow={runningWorkflow} />
        <p className="wf-gallery__caption">真实对话复用的记录摘要壳，不要求阶段或总进度。</p>
        <RecordedDockExample />
      </section>
      <section id="inline-rename" className="wf-gallery__section">
        <p className="wf-gallery__caption"><ThemeActionEditIcon size={13} /><b>原位改名</b><span>名称、选区、等待和错误共用一套交互。</span></p>
        <InlineRenameExample />
      </section>
      </div>
    </main>
  )
}
