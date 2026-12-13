import { NoticeIcon, NoticeSurface } from '@agentmux/client-ui/components/Notice'
import { ContentCopyButton } from '@agentmux/client-ui/components/ContentCopyButton'
import type { ReactNode } from 'react'
import { serviceNoticeAriaLive, serviceNoticeTone, type RenderableServiceNotice } from '../lib/service-window-notice'
import { ServiceNoticeDisclosure } from './ServiceNoticeDisclosure'
import type { ServiceNoticeItem } from '../lib/use-service-notices'
import { SurfaceState } from './SurfaceState'

export type ServiceNoticeDisclosureIdentity = Pick<ServiceNoticeItem, 'id' | 'occurrence' | 'cause' | 'readKey' | 'readScope' | 'readOrigin'> & {
  scope: string
  available?: boolean
  visible?: boolean
}

/**
 * 服务窗（AGENTS.md《健康能力与未知状态》）。像窗口上贴的一条告示：停在旁边，不挡路，也不消失。
 *
 * 它**不是** toast（会自己消失，用户就再也无从知道自己在降级状态里），**不是**错误弹窗
 * （会抢焦点、挡住工作，且在说「你完了」——而事实是「能干活，只是少一项能力」）。它说清三件事：
 * 哪一步没走通、现在按什么状态在跑、要恢复完整能力该做什么。收起只改变呈现；事实仍可复查。
 *
 * 这个组件是纯展示：分不分得清、要不要出现、说什么，全在 `lib/service-window-notice.ts` 判定。
 * 拿到 null 就渲染 null（healthy 与 agent-broken 都不由服务窗承载）——调用方把判定结果直接传进来。
 */
export function ServiceWindowNotice({
  notice, summary, disclosure, actions, inlineActions, title, layout = 'inline'
}: {
  notice: RenderableServiceNotice | null
  /** Concise three facts supplied by the same projection owner; original text stays in details. */
  summary?: RenderableServiceNotice['notice']
  /** Local passive notices opt in; inbox/popover consumers keep the full content. */
  disclosure?: ServiceNoticeDisclosureIdentity
  actions?: ReactNode
  /** Existing recovery actions that stay reachable beside a collapsed notice. */
  inlineActions?: ReactNode
  title?: string
  layout?: 'inline' | 'surface'
}) {
  if (disclosure) {
    const { scope, available, visible, ...identity } = disclosure
    return <ServiceNoticeDisclosure scope={scope} notices={notice ? [{ ...identity, notice }] : []}
      {...(available === undefined ? {} : { available })} {...(visible === undefined ? {} : { visible })}
      {...(title ?? summary?.step ? { title: title ?? summary!.step } : {})} actions={actions} inlineActions={inlineActions}>
      <ServiceWindowNotice notice={notice} />
    </ServiceNoticeDisclosure>
  }
  if (!notice) return null
  // 分不清与流程降级用同一种告示形态，只以 data 属性区分语气：两者都不阻断、都不静默。
  // 音量不在这里挑——由判定层按 kind（承载存活判定）派生：降级/分不清轻声（polite），只有真正
  // 需要打断的那一档才 assertive。role 跟着音量走，保持 ARIA 语义一致（assertive⟺alert）。
  const ariaLive = serviceNoticeAriaLive(notice.kind)
  const visible = summary ?? notice.notice
  const { step, mode, restore } = notice.notice
  return (
    <NoticeSurface as="aside" appearance="row"
      className={`service-window service-window--${layout}`}
      data-kind={notice.kind}
      role={ariaLive === 'assertive' ? 'alert' : 'status'}
      aria-live={ariaLive}
    >
      <SurfaceState layout={layout}
        identity={<NoticeIcon tone={serviceNoticeTone(notice.kind)} size={layout === 'surface' ? 24 : 14} />}
        title={visible.step}
        description={<><span className="service-window__mode">{visible.mode}</span><span className="service-window__restore">{visible.restore}</span></>}
        actions={<>{actions}<ContentCopyButton identity={notice.kind} className="ui-notice__copy-action" text={[step, mode, restore].join('\n')}
          label="Copy diagnostics" actionLabel="Copy diagnostics" /></>}
        details={summary ? { summary: 'Details', content:
          <div className="service-window__original" tabIndex={0} aria-label={`Complete details: ${notice.notice.step}`}>
            <strong>{notice.notice.step}</strong>
            <span>{notice.notice.mode}</span>
            <span>{notice.notice.restore}</span>
          </div>
        } : undefined} />
    </NoticeSurface>
  )
}
