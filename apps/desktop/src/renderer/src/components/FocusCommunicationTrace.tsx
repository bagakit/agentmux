import { focusBodyExcerpt } from '../lib/focus-work-clips'
import { memo, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { createPortal } from 'react-dom'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { collaborationSubjectKey } from '../lib/agent-collaboration'
import { focusCommunicationTrace, receivedMessageTrace, readFocusOriginalMessage, type FocusCommunicationStep } from '../lib/focus-communication-trace'
import type { MessageTarget } from '../lib/focus-timeline-messages'
import type { TimeWindow } from '../lib/timeline-scale'
import type { Connection, FocusCardConnection } from './FocusConnectionDrawing'
import { FocusRelations } from './FocusCardRelations'
import { useClipMarkdown } from './FocusExcerpt'
import { useTraceExcerpt } from './FocusTimelineMail'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const Previous = semanticIconComponent('navigation.previous')
const Next = semanticIconComponent('navigation.next')
const Close = semanticIconComponent('action.close')
const Read = semanticIconComponent('object.conversation')
const Locate = semanticIconComponent('action.locate')
const Arrow = semanticIconComponent('conversation.outgoing')
const arrival = { input: 'Input', delivered: 'Delivered', submitted: 'Notification submitted', concurrent: 'Both working' }
type Format = (at: number, compact?: boolean) => string

function Original({ step, time, target, onRead }: { onRead: (body: string | undefined) => void; step: FocusCommunicationStep; time: Format; target: MessageTarget | undefined }) {
  const [result, setResult] = useState<{ body?: string; error?: string } | null>(null)
  const pending = useRef<object | null>(null)
  useLayoutEffect(() => () => { pending.current = null }, [])
  const { message, sender, recipient } = step
  function open(next: boolean) {
    if (!next) { pending.current = null; setResult(null); return }
    const request = {}
    pending.current = request
    setResult({})
    const current = () => pending.current === request
    void readFocusOriginalMessage(message, current).then(record => {
      if (!current()) return
      onRead(record?.envelope.body)
      setResult(record ? { body: record.envelope.body } : { error: 'Original message unavailable' })
    }, error => {
      if (current()) setResult({ error: error instanceof Error ? error.message : 'Could not read the original message' })
    })
  }
  return <Dialog.Root open={!!result} onOpenChange={open}>
    <Dialog.Trigger asChild><IconButton type="button" className="focus-trace__read" aria-label="Read original message">
      <Read size={15} /><span>Read original</span>
    </IconButton></Dialog.Trigger>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="dialog-surface focus-trace-original" onKeyDown={event => event.stopPropagation()}>
        <header><Dialog.Title>{sender} → {recipient}</Dialog.Title>
          <Dialog.Close asChild><IconButton type="button" aria-label="Close original message"><Close size={15} /></IconButton></Dialog.Close>
        </header>
        <p>Sent {time(message.at)}{target ? ' · ' + arrival[target.kind] + ' ' + time(target.at) : ''}</p>
        {result?.body !== undefined ? <div className="focus-trace-original__body" tabIndex={0}>{result.body}</div>
          : <p role="status">{result?.error ?? 'Reading original…'}</p>}
        <footer>{message.messageId} · {step.coverage}</footer>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}

type Choice = { thread: string; key: string; source: string }
type Selection = Choice & { choices: Choice[]; entry?: { key: string; restore(): void } }

function threadChoice(key: string, trace: FocusCommunicationStep['message']['trace']): Choice {
  return { thread: trace.id, key, source: collaborationSubjectKey(trace.subject) }
}

export function useCommunicationTrace(svg: RefObject<SVGSVGElement | null>, edges: readonly FocusCardConnection[],
  paths: readonly Connection[], range: TimeWindow, time: Format = String, onFrame: ((start: number, through: number) => void) | undefined,
  onRecipients: ((keys: ReadonlySet<string> | null) => void) | undefined,
  reveal: (step: FocusCommunicationStep) => MessageTarget | undefined, questionKey?: string) {
  const scope = useContext(FocusRelations)
  const { unplaced, pin } = scope ?? {}
  const originals = scope?.originals ?? edges
  const [picked, select] = useState<Selection | null>(null)
  const pinned = picked?.entry ? picked.thread : undefined
  const entry = useMemo(() => {
    if (!questionKey) return
    const trace = receivedMessageTrace(originals, questionKey, pinned)
    return trace && threadChoice(questionKey, trace)
  }, [originals, questionKey, pinned])
  const selection = picked?.entry && (picked.entry.key !== entry?.key || picked.thread !== entry.thread) ? null : picked
  useLayoutEffect(() => { if (picked && !selection) select(null) }, [picked, selection])
  const threadEntry = useMemo(() => entry && ({
    open: (restore: () => void) => select({ ...entry, entry: { key: entry.key, restore }, choices: [entry] })
  }), [entry])
  const navigation = useRef({ range, reveal, onFrame })
  useLayoutEffect(() => { navigation.current = { range, reveal, onFrame } }, [range, reveal, onFrame])
  const begin = useCallback((edge: Connection) => {
    if (edge.kind !== 'communication' || !edge.members) return
    const threads = new Map<string, Choice>()
    for (const { message } of edge.members) {
      const trace = message.trace
      if (trace && !threads.has(trace.id)) threads.set(trace.id, threadChoice(message.key, trace))
    }
    const choices = [...threads.values()]
    if (choices.length) select({ ...choices[0]!, choices })
  }, [])
  const choices = selection?.choices
  useLayoutEffect(() => {
    if (!choices || !pin) return
    pin(new Set(choices.map(choice => choice.source)))
    return () => pin(null)
  }, [choices, pin])
  const thread = selection?.thread
  const steps = useMemo(() => thread ? focusCommunicationTrace(originals, thread, unplaced) : [], [originals, thread, unplaced])
  const recipients = useMemo(() => thread ? new Set(steps.flatMap(item => item.to ? [item.to] : [])) : null, [thread, steps])
  const stableRecipients = useShallow((keys: typeof recipients) => keys)(recipients)
  useLayoutEffect(() => {
    if (!stableRecipients || !onRecipients) return
    onRecipients(stableRecipients)
    return () => onRecipients(null)
  }, [stableRecipients, onRecipients])
  const index = steps.findIndex(step => step.message.key === selection?.key)
  const step = steps[index]
  const selectedKey = step?.message.key
  const path = selectedKey ? paths.find(edge => edge.kind === 'communication' && edge.origin?.message?.key === selectedKey) : undefined
  const target = path?.kind === 'communication' ? path.members?.find(member => member.message.key === selectedKey)?.target : undefined
  const host = selection && (svg.current?.closest('.recent-focus') ?? svg.current?.closest('.recent-focus__viewport'))
  // A zoom can redraw the route twice within a commit. The controls and
  // original reader depend on the selected message, not SVG coordinates.
  const panel = selection && host && createPortal(<TraceBar selection={selection} steps={steps} index={index}
    time={time} kind={target?.kind} receivedAt={target?.at} canFrame={!!onFrame}
    svg={svg} host={host} select={select} navigation={navigation} />, host)
  return { begin, path, selectedKey, panel, threadEntry }
}

type Navigation = {
  range: TimeWindow
  reveal: (step: FocusCommunicationStep) => MessageTarget | undefined
  onFrame: ((start: number, through: number) => void) | undefined
}

const TraceBar = memo(function TraceBar({ selection, steps, index, time, kind, receivedAt, canFrame, svg, host, select, navigation }: {
  selection: Selection; steps: readonly FocusCommunicationStep[]; index: number; time: Format
  kind: MessageTarget['kind'] | undefined; receivedAt: number | undefined; canFrame: boolean
  svg: RefObject<SVGSVGElement | null>; host: Element
  select: (next: Selection | null) => void; navigation: RefObject<Navigation>
}) {
  const dock = useRef<HTMLDivElement>(null)
  const step = steps[index]
  // Only the open step may reuse its explicitly read letter. Never prefetch a thread.
  const [opened, setOpened] = useState<{ key: string; thread: string; text: string }>()
  const excerpt = useTraceExcerpt(step) ?? (opened && opened.key === step?.message.key && opened.thread === selection.thread ? opened.text : undefined)
  const markdown = useClipMarkdown(excerpt)
  useLayoutEffect(() => { dock.current?.focus({ preventScroll: true }) }, [selection])
  const end = () => {
    const anchor = (selection.entry ? host.querySelector<HTMLElement>('.focus-find__open-thread') : undefined) ??
      svg.current?.querySelector<SVGGElement>('[aria-pressed=true]') ??
      host.querySelector<HTMLElement>('[aria-label="Focus window size"]')
    select(null)
    selection.entry?.restore()
    anchor?.focus({ preventScroll: true })
  }
  const show = (item: FocusCommunicationStep) => {
    const at = item.message.at
    const { reveal, range, onFrame } = navigation.current
    const through = reveal(item)?.at ?? at
    if (item === step || at < range.start || through > range.end) onFrame?.(at, through)
    if (item !== step) select({ ...selection, key: item.message.key })
  }
  const move = (delta: number) => {
    const next = steps[index + delta]
    if (step && next) show(next)
  }
  const previous = step && steps.find(item => item.message.messageId === step.message.trace.replyTo &&
    item.message.trace.sequence < step.message.trace.sequence)
  const endpoint = kind && receivedAt !== undefined ? { kind, at: receivedAt } : undefined
  const stamp = step && `Sent ${time(step.message.at)} · ${endpoint ? arrival[endpoint.kind] + ' ' + time(endpoint.at) : 'Endpoints not in view'}`
  return <div className="focus-trace" tabIndex={-1} role="group" aria-label="Trace thread" ref={dock}
    onKeyDown={event => {
      if (event.target instanceof HTMLSelectElement || event.defaultPrevented || event.nativeEvent.isComposing ||
          event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return
      if (event.key === 'Escape') end()
      else if (event.key === 'ArrowLeft') move(-1)
      else if (event.key === 'ArrowRight') move(1)
      else return
      event.preventDefault()
      event.stopPropagation()
    }}>
    {step ? <>
      <IconButton type="button" aria-label="Previous message in thread" title="Previous message (←)" disabled={!index} onClick={() => move(-1)}><Previous size={14} /></IconButton>
      <span className="focus-trace__position" title={step.coverage} aria-description={step.coverage}>
        {selection.entry && <span className="focus-trace__thread">Thread </span>}{index + 1} / {steps.length}
      </span>
      <IconButton type="button" aria-label="Next message in thread" title="Next message (→)" disabled={index + 1 === steps.length} onClick={() => move(1)}><Next size={14} /></IconButton>
      {selection.choices.length > 1 && <select aria-label="Threads on this arrow" value={selection.thread}
        onChange={event => {
          const choice = selection.choices.find(item => item.thread === event.target.value)
          if (choice) select({ ...selection, ...choice })
        }}>{selection.choices.map((choice, i) => <option value={choice.thread} key={choice.thread}>Thread {i + 1}</option>)}</select>}
      <span className="focus-trace__step" aria-live="polite" aria-atomic="true">
        <span className="focus-trace__route">
          <strong title={step.sender}>{step.sender}</strong><Arrow size={13} aria-label="to" /><strong title={step.recipient}>{step.recipient}</strong>
        </span>
        {excerpt ? <span className="focus-trace__excerpt" dir="auto" title={markdown?.plain ?? excerpt}>{markdown?.formatted ?? excerpt}</span>
          : <span className="focus-trace__fallback">No excerpt available</span>}
        <span className="focus-trace__time" title={`${stamp} · ${step.coverage}`}>
          <span>{stamp}</span>
          <span>{endpoint ? <>{arrival[endpoint.kind]} <time dateTime={new Date(endpoint.at).toISOString()}>{time(endpoint.at, true)}</time></>
            : <>Sent {time(step.message.at, true)}</>}</span>
        </span>
      </span>
      {previous && previous !== steps[index - 1] && <button type="button" className="focus-trace__parent" onClick={() => show(previous)}>In reply to #{steps.indexOf(previous) + 1}</button>}
      {canFrame && <IconButton type="button" title="Zoom to message" aria-label="Zoom to message" onClick={() => show(step)}><Locate size={14} /></IconButton>}
      <Original step={step} key={step.message.key} time={time} target={endpoint ?? step.message.arrival} onRead={body => {
        const text = body && focusBodyExcerpt(body)
        setOpened(text ? { key: step.message.key, thread: selection.thread, text } : undefined)
      }} />
    </> : <span role="status">Message outside the loaded thread</span>}
    <IconButton type="button" aria-label="Exit thread trace" title="Exit thread trace (Esc)" onClick={end}><Close size={14} /></IconButton>
  </div>
})
