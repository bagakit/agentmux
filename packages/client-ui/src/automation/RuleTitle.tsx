import { useId, useLayoutEffect, useRef, useState } from 'react'
import { normalizeAutomationTitle, type Row } from '@agentmux/automation'
import { mintObjectId } from '@agentmux/core/object-id'
import { Button } from '../components/Button.js'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { SemanticIcon as Icon } from '../theme/semantic-icon.js'
import type { Display } from './display.js'
import type { AutomationWorkbenchProps } from './index.js'

type Rename = NonNullable<AutomationWorkbenchProps['onRename']>
type Draft = { source: Row; title: string }
type Attempt = Draft & { operationId: string; status: 'saving' | Awaited<ReturnType<Rename>> }

// The detail may close while a receipt is outstanding. Keep each submitted intent
// with its authenticated owner, original typed reference and receiver.
export function useRuleRename(key: string | undefined, rename: Rename | undefined) {
  const [attempts, setAttempts] = useState(() => new Map<string, Attempt>())
  if (!key || !rename) return
  const attempt = attempts.get(key)
  const update = (next?: Attempt) => setAttempts(previous => {
    const copy = new Map(previous)
    if (next) copy.set(key, next)
    else copy.delete(key)
    return copy
  })
  return {
    attempt,
    dismiss: () => update(),
    async submit(draft: Draft) {
      if (attempt?.status === 'saving') return
      const request = attempt ?? { ...draft, operationId: mintObjectId() }
      update({ ...request, status: 'saving' })
      const status = await rename(request.source, request.title, request.operationId).catch(() => 'unknown' as const)
      update(status === 'confirmed' ? undefined : { ...request, status })
    },
  }
}

export type RenameEditor = NonNullable<ReturnType<typeof useRuleRename>>

export function RuleTitle({ row, editor, display: { t } }: { row: Row; editor: RenameEditor; display: Display }) {
  const { attempt, submit, dismiss } = editor
  const [draft, setDraft] = useState<Draft>()
  const input = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const restore = useRef(false)
  const description = useId()
  const editing = attempt ?? draft
  const active = !!editing
  useLayoutEffect(() => {
    if (active) {
      input.current?.focus()
      input.current?.select()
    } else if (restore.current) {
      trigger.current?.focus({ preventScroll: true })
      restore.current = false
    }
  }, [active])

  if (!editing) return <div className="aw-rule-title">
    <h2>{row.title}</h2>
    <button type="button" ref={trigger} className="aw-rename-trigger" onClick={() => setDraft({ source: row, title: row.title })}>
      <Icon name="action.edit" size={14} />{t('Rename', '重命名')}
    </button>
  </div>

  const { source, title } = editing
  const busy = attempt?.status === 'saving'
  const retry = attempt?.status === 'unknown'
  const unavailable = attempt?.status === 'unavailable'
  const stale = source.title !== row.title || source.basis !== row.basis
  const conflict = !busy && !retry && !unavailable && (stale || attempt?.status === 'conflict')
  const valid = normalizeAutomationTitle(title)
  const disabled = busy || unavailable || conflict || !valid || (!retry && valid === source.title)
  function close() {
    if (busy) return
    restore.current = true
    setDraft(undefined)
    if (attempt) dismiss()
  }
  function save() {
    if (disabled || !valid) return
    restore.current = true
    setDraft(undefined)
    void submit({ source, title: valid })
  }
  const message = busy ? t('Saving…', '正在保存…')
    : retry ? t('Save unconfirmed. Retry sends the same request.', '保存结果未确认。重试会再次发送原请求。')
    : unavailable ? t('Original Host unavailable or access denied. Refresh Automation.', '原主机不可用或权限不足，请刷新 Automation。')
    : conflict ? t('The rule changed. Review the latest name before saving.', '规则已变更，请核对最新名称后再保存。')
    : !valid ? t('Use 1–80 characters on one line.', '请使用 1 至 80 个字符，不能换行。')
    : t('Public name for the whole rule, across all dates. The message stays the same.', '公开名称用于整条规则的所有日期，不改变消息内容。')
  return <div className="aw-rename" onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) restore.current = false
  }} onKeyDown={event => {
    if (isImeOwnedKeyboardEvent(event)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'Enter' && event.target === input.current) {
      event.preventDefault()
      save()
    }
  }}>
    <h2>{row.title}</h2>
    <input ref={input} type="text" value={title} readOnly={!!attempt}
      aria-label={t('Rule name', '规则名称')} aria-describedby={description} aria-invalid={!valid}
      onChange={event => setDraft({ source, title: event.target.value })} />
    <small role="status" id={description} data-tone={!busy && (!!attempt || !valid || conflict) ? 'warn' : undefined}>{message}</small>
    <div>
      <Button className="aw-rename-cancel" disabled={busy} onClick={close}>
        {retry ? t('Dismiss', '关闭') : t('Cancel', '取消')}
      </Button>
      {conflict ? <Button className="aw-rename-review" onClick={() => {
        dismiss()
        setDraft({ source: row, title })
        input.current?.focus()
      }}>{t('Use current rule', '按当前规则编辑')}</Button>
      : <Button className="aw-rename-save" variant="primary" disabled={disabled} onClick={save}>
        {retry ? t('Retry', '重试') : t('Save', '保存')}
      </Button>}
    </div>
  </div>
}
