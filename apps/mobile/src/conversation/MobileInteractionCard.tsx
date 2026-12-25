import { useMemo, useReducer, type ComponentProps } from 'react'
import type { AgentMuxAgentSession, AgentMuxInteractionResponse, AgentMuxQuestionAnswer, AgentMuxQuestionRequest } from '@agentmux/core'
import { draftMatchesAnswers, interactionDraftKey, readInteractionDraft } from './local-drafts'
import { AgentInteractionCard } from '@agentmux/client-ui/components/AgentInteractionCard'
import { ContentCopyButton } from '@agentmux/client-ui/components/ContentCopyButton'
import type { MobileLocalDrafts } from './local-drafts-owner'

function otherAnswers(local: MobileLocalDrafts, key: string, request: AgentMuxQuestionRequest, sent?: ReadonlyMap<string, AgentMuxQuestionAnswer>) {
  const copies: string[] = []
  function include(rows: string | undefined) {
    const copy = readInteractionDraft(request, rows)
    if (!copy?.size || sent && draftMatchesAnswers(copy, sent)) return
    copies.push(request.questions.flatMap(question => {
      const answer = copy.get(question.id)
      if (!answer) return []
      const value = answer.text ?? question.options.find(option => option.id === answer.optionId)?.label
      return [question.prompt, value]
    }).join('\n'))
  }
  if (sent) include(local.interactionDraft(key))
  local.conflicts.forEach((item, index) => {
    if (item.bucket !== 'drafts' || item.key !== key || typeof item.value !== 'string') return
    include(local.questionDraftCopyIndex(key) === index ? local.drafts.get(key) : item.value)
  })
  return copies
}

export function MobileInteractionCard({ local, session, runtimeId, confirmedResponse, onDraftNotice, ...props }: ComponentProps<typeof AgentInteractionCard> & {
  local: MobileLocalDrafts
  session: AgentMuxAgentSession | null
  runtimeId: string | null | undefined
  confirmedResponse: AgentMuxInteractionResponse | undefined
  onDraftNotice(): void
}) {
  const { request } = props
  const [, redraw] = useReducer(value => value + 1, 0)
  const key = useMemo(() => {
    if (request.kind !== 'question' || !runtimeId || !session?.hostId || !request.id ||
        request.agentSessionId !== session.agentSessionId || !request.evidence?.run?.runId ||
        request.evidence.run.runId !== session.run.runId) return
    return interactionDraftKey(request, runtimeId, session.hostId)
  }, [request, runtimeId, session?.hostId, session?.agentSessionId, session?.run.runId])
  const rows = key ? local.interactionDraft(key) : undefined
  // The controller matched this intent to the exact active request. Its durable
  // answer remains the displayed original after reload or a peer's later edit.
  const sent = useMemo(() => {
    if (!props.disabled || request.kind !== 'question' || confirmedResponse?.kind !== 'question' ||
        confirmedResponse.requestId !== request.id || confirmedResponse.outcome !== 'answered' ||
        !Array.isArray(confirmedResponse.answers)) return
    return new Map(confirmedResponse.answers.map(answer => [answer.questionId, answer]))
  }, [confirmedResponse, props.disabled, request])
  const answers = useMemo(() => sent ?? (request.kind === 'question' && key ? readInteractionDraft(request, rows) : null),
    [sent, key, request, rows])
  const copies = useMemo(() => request.kind === 'question' && key && (sent || local.conflicts.length)
    ? otherAnswers(local, key, request, sent) : [], [key, request, local, local.conflicts, sent, rows])
  if (!key || request.kind !== 'question') return <AgentInteractionCard {...props} />
  if (!answers) return <AgentInteractionCard {...props} sourceNotice="无法核对本机答案草稿，已保留原记录。新编辑只留在当前表单。" />
  const onAnswer = (answer: AgentMuxQuestionAnswer) => {
    const current = readInteractionDraft(request, local.interactionDraft(key))
    if (!current) return
    current.set(answer.questionId, answer)
    const next = JSON.stringify([...current.values()].map(item => item.optionId === undefined
      ? [item.questionId, 'text', item.text] : [item.questionId, 'option', item.optionId]))
    const before = local.notice
    void local.saveInteractionDraft(key, next).then(saved => {
      if (!saved || before !== local.notice || local.conflicts.some(item => item.key === key)) onDraftNotice()
    })
    redraw()
  }
  return <>
    <AgentInteractionCard {...props} questionDraft={{ answers, onAnswer }} />
    {copies.length > 0 && <details key={key} className="mobile-conversation__notice"><summary>{sent ? '未发送的答案草稿' : '保全的其他答案草稿'}</summary>
      {copies.map((text, index) => <div key={index}><pre>{text}</pre>
        <ContentCopyButton text={text} identity={key} label="复制这份答案草稿" /></div>)}
    </details>}
  </>
}
