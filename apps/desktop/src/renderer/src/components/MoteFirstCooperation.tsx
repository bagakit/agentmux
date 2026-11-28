import { Button } from '@agentmux/client-ui/components/Button'
import { ComposerTextarea, InputGroup } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { useEffect, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { FileReadResult } from '@agentmux/core'
import { prepareMoteCooperationDraft } from '../lib/mote-cooperation'
import { useLauncherState } from '../lib/launcher-state'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { MoteBehaviorAction } from './MoteBehaviorDialog'
import { isMacPlatform } from '../lib/host-platform'

const ThemeKeyEnterIcon = semanticIconComponent('control.key-enter')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeNavigationForwardIcon = semanticIconComponent('navigation.forward')
const Create = semanticIconComponent('action.create-discussion')
const Down = semanticIconComponent('navigation.down')


/** Optional real-question entry. Original Launcher owns the input and original Files own its sources. */
export function MoteFirstCooperation({ scope, reference, disclosure = false, language = 'en', onPrepared }: {
  scope: MoteWorkfaceScope; reference?: WorkbenchProjectionSelection | null | undefined; disclosure?: boolean; language?: 'en' | 'zh'
  onPrepared?(selection: WorkbenchProjectionSelection): void
}) {
  const local = language === 'zh'
  const copy = local ? {
    discussion: '新建独立讨论', first: '开始合作', question: '想讨论的问题', placeholder: '写下想单独讨论的问题…',
    firstPlaceholder: '写下你想聊的事…', reading: '正在读取已保存的资料…', prepare: '准备独立讨论草稿',
    sources: '本次讨论引用的资料', read: '已读取', unknown: '未确认',
    pending: '正在准备草稿…', review: '检查独立讨论草稿', resume: '继续独立讨论草稿'
  } : {
    discussion: 'New discussion', first: 'Start working together', question: 'A question for this Mote', placeholder: 'A separate discussion…',
    firstPlaceholder: 'What’s on your mind?', reading: 'Reading the saved profile…', prepare: 'Prepare this question in a new discussion',
    sources: 'Materials brought into this question', read: 'Saved file read', unknown: 'Unconfirmed',
    pending: 'Preparing discussion…', review: 'Review draft', resume: 'Continue draft'
  }
  const key = 'mote-cooperation:' + JSON.stringify([scope.workspace.hostId, scope.workspace.id,
    scope.workspace.path, scope.topic.id, scope.topic.directoryPath, scope.rootPath])
  const question = useLauncherState(state => state.drafts[key]?.prompt ?? '')
  const persistenceIssue = useLauncherState(state => state.persistenceIssue)
  const [pending, setPending] = useState(false)
  const [issue, setIssue] = useState<string | null>(null)
  const [sources, setSources] = useState<readonly { path: string; observation: FileReadResult }[]>([])
  const lifetime = useRef<object>({}), flight = useRef(false)
  const referenceKey = JSON.stringify(reference)
  useEffect(() => {
    lifetime.current = {}; flight.current = false; setPending(false); setIssue(null); setSources([])
    return () => { lifetime.current = {} }
  }, [key, referenceKey])

  async function prepare() {
    if (flight.current || !question.trim()) return
    const epoch = lifetime.current, draft = useLauncherState.getState().drafts[key]
    const stillCurrent = () => lifetime.current === epoch && useLauncherState.getState().drafts[key] === draft
    flight.current = true; setPending(true); setIssue(null)
    try {
      const result = await prepareMoteCooperationDraft(scope, reference, { question }, stillCurrent)
      if (stillCurrent()) setSources(result.sources)
      // The successful preparation itself selects the new Launcher, which can retire this field's original reference.
      onPrepared?.(result.selection)
    } catch (cause) { if (lifetime.current === epoch) setIssue(presentError(cause)) }
    finally { if (lifetime.current === epoch) { flight.current = false; setPending(false) } }
  }
  const content = <section className="mote-cooperation-entry" aria-label={disclosure ? local ? copy.discussion : 'Start a new discussion' : copy.first}>
    <InputGroup variant="prompt" aria-invalid={Boolean(issue)}>
      <ComposerTextarea aria-label={copy.question} rows={1} value={question}
        placeholder={disclosure ? copy.placeholder : copy.firstPlaceholder}
        onValueChange={value => useLauncherState.getState().setDraft(key, 'prompt', value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isImeOwnedKeyboardEvent(event)) {
            event.preventDefault(); void prepare()
          }
        }} />
      {local && disclosure ? <Button className="mote-cooperation-entry__prepare" aria-label={copy.prepare} aria-busy={pending || undefined}
        disabled={pending || !question.trim()} onClick={() => void prepare()}>{pending ? '准备中…' : '打开草稿'}</Button>
        : <MoteBehaviorAction label={pending ? local ? copy.reading : 'Reading original materials' : copy.prepare}
          disabled={pending || !question.trim()} busy={pending}
          onClick={() => void prepare()}>{pending ? <ThemeStatusLoadingIcon size={14} animation="spin" /> : <ThemeNavigationForwardIcon size={16} />}</MoteBehaviorAction>}
    </InputGroup>
    <span className="mote-cooperation-entry__shortcut" aria-hidden="true">{isMacPlatform() ? '⌘' : 'Ctrl'} <ThemeKeyEnterIcon size={11} /></span>
    {local && disclosure && !pending ? <p className="mote-details__hint">先准备草稿，打开后可以继续编辑。</p> : null}
    {pending ? <p className="mote-details__hint" role="status">{copy.reading}</p> : null}
    {issue ? <p className="mote-details__issue" role="status">{issue}</p> : null}
    {persistenceIssue ? <p className="mote-details__issue" role="status">{persistenceIssue}</p> : null}
    {sources.length ? <details className="mote-cooperation-entry__sources"><summary>{copy.sources}</summary>
      {sources.map(({ path, observation }) => <p key={path} className="mote-details__hint" title={observation.result.status === 'read' ? observation.result.document.revision : undefined}>
        {path.split('/').at(-1)} · {observation.result.status === 'read' ? copy.read : copy.unknown}
      </p>)}
    </details> : null}
  </section>
  return disclosure ? <details className="mote-new-discussion">
    <summary>
      {local ? <Create size={14} className="mote-new-discussion__symbol" /> : null}
      <span>{pending ? copy.pending : issue || persistenceIssue ? copy.review : question ? copy.resume : copy.discussion}</span>
      {local ? <Down size={13} className="mote-new-discussion__chevron" /> : <ThemeNavigationForwardIcon size={13} />}
    </summary>
    <div className="mote-new-discussion__body">{content}</div>
  </details> : content
}
