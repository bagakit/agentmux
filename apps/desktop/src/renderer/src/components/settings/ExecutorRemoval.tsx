import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useRef, useState } from 'react'
import { configValuesEqual } from '../../../../shared/config-edit'
import type { HostConfig } from '../../../../shared/contracts'
import { ConfirmationDialog } from '../ConfirmationDialog'
import type { RotationDraft } from './executor-profile-draft'
import './executor-removal.css'

const Remove = semanticIconComponent('action.remove')

type TemplateDraft = { label: string; rotation: RotationDraft | undefined }
type TemplateRemoval = {
  kind: 'template'
  executorId: string
  draft: TemplateDraft
  expected: TemplateDraft | undefined
  saved: TemplateDraft | undefined
}

export type RegistrationRemoval = {
  kind: 'registration'
  host: HostConfig
  runtimeId: string
  executorId: string
  label: string
  registrationRevision: string | undefined
  profileCount: number
}

function profiles(count: number) {
  return count === 1 ? '1 profile' : `${count} profiles`
}

function removalCopy(target: TemplateRemoval | RegistrationRemoval, reviewing: boolean) {
  if (target.kind === 'registration') {
    const { host, executorId, label, profileCount } = target
    return {
      scope: 'Host registration',
      detail: target.registrationRevision
        ? `Removes this registration immediately from ${host.label}.`
        : 'Refresh Host executors to check this registration before removing it.',
      count: profileCount,
      action: 'Remove registration',
      title: 'Remove this Host registration?',
      subject: `${label} · ${executorId} on ${host.label} (${host.id})`,
      description: `This immediately removes the registered command${profileCount ? ' and its ' + profiles(profileCount) : ''} from this Host. A Provider default with the same ID may remain. Retained sessions, history or pending launches can prevent removal.`
    }
  }
  const { draft, expected, saved, executorId } = target
  const label = draft.label.trim() || expected?.label || 'Untitled executor'
  const count = draft.rotation?.profiles.length ?? 0
  if (!expected) return {
    scope: 'Unsaved executor',
    detail: 'Discards the entire draft immediately.',
    count,
    action: 'Discard draft',
    title: 'Discard this executor draft?',
    subject: `${label} · ${executorId}`,
    description: `This immediately discards the entire unsaved executor${count ? ' and its ' + profiles(count) : ''}. Saved executors stay unchanged.`
  }
  const savedCount = (saved ?? expected).rotation?.profiles.length ?? 0
  const changes = reviewing && !configValuesEqual(draft, expected)
    ? `Your unsaved edits to “${label}”${count !== savedCount ? ' (' + profiles(count) + ' in this draft)' : ''} will be lost on save. You can undo before saving. ` : ''
  return {
    scope: 'Global template',
    detail: 'Deletes the entire template when you save all executors.',
    count,
    action: 'Delete executor',
    title: 'Delete the entire executor?',
    subject: `${saved?.label ?? expected.label} · ${executorId}`,
    description: `“Save all executors” will delete this global template${savedCount ? ' and its ' + profiles(savedCount) : ''}. ` +
      changes + 'Host registrations stay unchanged.'
  }
}

/** Confirm only the reviewed template or Host publication, even if the inventory refreshes in place. */
export function ExecutorRemoval<T extends TemplateRemoval | RegistrationRemoval>({ active, busy, target, onConfirm }: {
  active: boolean
  busy: boolean
  target: T
  onConfirm(target: T): void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [request, setRequest] = useState<T | null>(null)
  const reviewing = active && !busy && request !== null && configValuesEqual(request, target)
  useEffect(() => { if (request && !reviewing) setRequest(null) }, [request, reviewing])
  const copy = removalCopy(target, reviewing)
  return <div className={target.kind === 'template' ? 'settings-executor-remove' : 'settings-registration-remove'}>
    <div className="executor-removal">
      <div className="executor-removal__scope">
        <strong>{copy.scope}{copy.count ? ` · ${profiles(copy.count)}` : ''}</strong>
        <span>{copy.detail}</span>
      </div>
      <Button type="button" aria-haspopup="dialog" ref={trigger} onClick={() => setRequest(target)}
        disabled={busy || (target.kind === 'registration' && !target.registrationRevision)}>
        <Remove size={13} />{copy.action}
      </Button>
    </div>
    <ConfirmationDialog open={reviewing} returnFocusRef={trigger} title={copy.title} subject={copy.subject}
      description={copy.description} confirmLabel={copy.action} onCancel={() => setRequest(null)}
      onConfirm={() => {
        if (!reviewing || !request) return
        setRequest(null)
        onConfirm(request)
      }} />
  </div>
}
