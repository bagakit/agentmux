import { MobileNotice } from '../notices/MobileNotice'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { AgentPostureControl } from '@agentmux/core'
import type { ComposerSuggestion } from '@agentmux/client-ui/components/AgentComposer'
import { matchingComposerCommandGroups } from '@agentmux/client-ui/composer-command-candidates'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { ComposerLayoutToggle, type ComposerToolPhase } from '@agentmux/client-ui/components/ComposerLayoutToggle'
import { SearchChoiceDialog, SearchChoiceOption } from '@agentmux/client-ui/widgets/search-choice'
import * as DropdownMenu from '@agentmux/client-ui/components/HoverDropdownMenu'

export function MobilePosturePicker({ control, statusUnconfirmed, actionFor }: {
  control: AgentPostureControl
  statusUnconfirmed: boolean
  actionFor(modeId: string): { operationId?: string | undefined; originalLabel?: string | undefined; staleDeclaration: boolean; select(): void }
}) {
  const statusId = useId()
  const menu = useRef<HTMLDivElement>(null)
  // Retire the open menu if a displayed check becomes a write, including during a touch.
  const [opened, setOpened] = useState<string | null>(null)
  const menuIdentity = () => JSON.stringify([control, control.modes.map(mode => actionFor(mode.id).operationId)])
  const open = opened !== null && opened === menuIdentity()
  const setOpen = (next: boolean) => setOpened(next ? menuIdentity() : null)
  useLayoutEffect(() => { if (!open && opened !== null) setOpened(null) }, [open, opened])
  return <span className="mobile-posture-picker">
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger className="composer-tool" aria-label={control.label} title={control.label}
        onPointerEnter={event => event.preventDefault()}
        // A finger can start scrolling the tool strip here. Only a completed tap opens the menu.
        onPointerDown={event => event.preventDefault()}
        onClick={() => setOpen(!open)}>
        <SemanticIcon name="status.authorized" size={15} /><span className="composer-tool__label">{control.label}</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
          <DropdownMenu.Content ref={menu} className="mobile-posture-menu" side="top" align="start" sideOffset={6} collisionPadding={8}
            onCloseAutoFocus={event => {
              // A previous menu can return focus after a second tap has opened its replacement.
              if (menu.current?.isConnected && menu.current !== event.target) event.preventDefault()
            }}
          aria-describedby={statusUnconfirmed ? statusId : undefined}
          onPointerEnter={event => event.preventDefault()}>
          <DropdownMenu.Group className="mobile-posture-menu__options">
            {statusUnconfirmed && <DropdownMenu.Label id={statusId} className="mobile-posture-menu__hint">
              运行状态未确认，切换结果以 Mac 为准。
            </DropdownMenu.Label>}
            {open && control.modes.map(mode => {
              const action = actionFor(mode.id)
              const label = action.originalLabel ?? mode.label
              return <DropdownMenu.Item key={JSON.stringify([mode.id, action.operationId])} className="mobile-posture-menu__item"
                data-tier={action.staleDeclaration ? undefined : mode.tier ?? 'safe'} textValue={label} onSelect={action.select}>
                <strong>{action.operationId && '核对 · '}{label}</strong>
                {action.staleDeclaration ? <small>仅核对原操作</small> : mode.description ? <small>{mode.description}</small> : null}
              </DropdownMenu.Item>
            })}
          </DropdownMenu.Group>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  </span>
}

export function MobileCommandPicker({ commands, disabled, onSelect, onOpenChange, loading, issue, retry }: {
  commands: readonly ComposerSuggestion[]
  disabled?: boolean
  onSelect(command: ComposerSuggestion): void
  onOpenChange?: ((open: boolean) => void) | undefined
  loading?: boolean | undefined; issue?: string | undefined; retry?: (() => void) | undefined
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => { onOpenChange?.(open); return () => onOpenChange?.(false) }, [open, onOpenChange])
  return <span className="mobile-command-picker">
    <SearchChoiceDialog open={open && !disabled} onOpenChange={setOpen} label="Commands" searchLabel="查找命令" clearLabel="清除命令查询"
      className="mobile-command-menu" trigger={<button type="button" className="composer-tool" disabled={disabled}
        aria-label="Choose a command" title="Choose a command">
        <SemanticIcon name="object.subcommand" size={14} /><span className="composer-tool__label">Commands</span>
      </button>}>
      {(query, choose) => {
        const groups = matchingComposerCommandGroups(commands, query)
        return <>
          {loading && <p className="mobile-command-menu__empty" role="status">读取自定义 Commands…</p>}
          {issue && <MobileNotice identity={[issue]} className="mobile-command-menu__empty" role="status">{issue}
            {retry && <button type="button" className="mobile-text-button" onClick={retry}>重试读取 Commands</button>}
          </MobileNotice>}
          <div className="mobile-command-menu__list">
            {[...groups].map(([group, items]) => <div className="composer__suggestion-group" role="group" aria-label={group || 'Commands'} key={group}>
              {groups.size > 1 && <h4>{group || 'Commands'}</h4>}
              {items.map(item => <SearchChoiceOption key={item.id ?? item.text}  className="mobile-posture-menu__item"
                title={item.description} onClick={() => choose(() => onSelect(item))}>
                <strong>{item.label ?? item.text}</strong>
                {item.description && <small>{item.description}</small>}
              </SearchChoiceOption>)}
            </div>)}
            {!loading && !issue && !groups.size && <p className="mobile-command-menu__empty" role="status">
              {commands.length ? '无匹配命令' : '当前对话没有可用命令，可以继续输入。'}
            </p>}
          </div>
        </>
      }}
    </SearchChoiceDialog>
  </span>
}

/** The same input layout control as Desktop; communication records have their own mailbox. */
export function MobileMessageTools({ refresh, commands = [], onCommand, skills, referenceTools, disabled, onCommandsOpenChange, commandsLoading, commandsIssue, retryCommands }: {
  refresh(): void
  commands?: readonly ComposerSuggestion[]
  onCommand?: ((command: ComposerSuggestion) => void) | undefined
  onCommandsOpenChange?: ((open: boolean) => void) | undefined
  commandsLoading?: boolean | undefined; commandsIssue?: string | undefined; retryCommands?: (() => void) | undefined
  skills?: ReactNode
  referenceTools?: ReactNode
  disabled?: boolean | undefined
}) {
  const [phase, setPhase] = useState<ComposerToolPhase>('collapsed')
  return <span className="composer-tools" data-mode={phase}>
    <span className="composer-tool-group" role="group" aria-label="Input layout"><ComposerLayoutToggle phase={phase} onChange={setPhase} /></span>
    {onCommand || referenceTools || phase !== 'collapsed' && skills ? <span className="composer-tool-group" role="group" aria-label="Skills, commands and references">
      {phase !== 'collapsed' ? skills : null}
      {onCommand ? <MobileCommandPicker commands={commands} {...(disabled !== undefined ? { disabled } : {})} onSelect={onCommand} onOpenChange={onCommandsOpenChange} loading={commandsLoading} issue={commandsIssue} retry={retryCommands} /> : null}
      {referenceTools}
    </span> : null}
    {phase !== 'collapsed' ? <span className="composer-tool-group" role="group" aria-label="Conversation refresh"><button type="button" className="composer-tool" aria-label="刷新对话" onClick={refresh}><SemanticIcon name="action.refresh" size={16} /></button></span> : null}
  </span>
}
