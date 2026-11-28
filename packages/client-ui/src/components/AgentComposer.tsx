import type { ComposerInsertionHandle, ComposerPasteImage, ComposerDropFiles } from '../lib/composer-insertion.js'
import { type ReactNode, type Ref, type FocusEventHandler } from 'react'
import { SemanticIcon } from '../theme/icons.js'
import { matchComposerShortcut } from '../lib/composer-keyboard.js'
import { ComposerCompletionEditor, type ComposerCompletionProps } from './ComposerCompletionEditor.js'
export type { ComposerSuggestion } from '../lib/composer-completion.js'
import { ComposerReferenceTool } from './ComposerReferenceTool.js'
import * as DropdownMenu from './DropdownMenu.js'
import type { ReadPastedImage } from './ConversationImage.js'
import type { ComposerSemanticReference } from '../lib/composer-semantic-reference.js'

export type AgentComposerProps = ComposerCompletionProps & {
  surfaceRef?: Ref<HTMLDivElement>
  onFocusCapture?: FocusEventHandler<HTMLDivElement>
  onBlurCapture?: FocusEventHandler<HTMLDivElement>
  onCompositionActivity?: import('./InlineComposer.js').InlineComposerProps['onCompositionActivity']
  onSelectionChange?: import('./InlineComposer.js').InlineComposerProps['onSelectionChange']
  active?: boolean
  value: string
  /** The host may own selected content that becomes text when explicitly submitted. */
  hasPendingContent?: boolean
  readPastedImage?: ReadPastedImage
  disabled: boolean
  editorLabel?: string
  placeholder: string
  activeFile?: string
  contextUsage?: ReactNode
  mailbox?: ReactNode
  aboveInput?: ReactNode | ((draft: string) => ReactNode)
  identity?: ReactNode
  onActivateSemanticReference?: (reference: ComposerSemanticReference) => void
  tools?: ReactNode | ((references: ReactNode) => ReactNode)
  // Accessible name for Send when its timing differs, e.g. it waits for a pending Agent request.
  submitLabel?: string
  // Name the host’s regular Enter action only when it differs from explicit Send.
  enterActionLabel?: string
  submitHint?: string
  feedback?: ReactNode
  postureTool?: ReactNode
  configurationTool?: ReactNode
  // The adapter atomically updates its draft and navigation. Non-null means handled; the shell
  // must not call the ordinary edit callback again, which would exit that navigation.
  historyNavigation?: 'browsing' | 'restored'
  onHistoryRecall?: (direction: 'older' | 'newer', draft: string, caret: number) => string | null
  onChange(value: string): void
  onSubmit?: () => void
  onQueue?: () => void
  onInterrupt?: () => void
  onReferenceActiveFile?: () => void
  onAttach?: () => void
  onPasteImage?: ComposerPasteImage
  onDropFiles?: ComposerDropFiles
  preparingImage?: boolean
  insertionRef?: Ref<ComposerInsertionHandle>
}

export function AgentComposer({
  surfaceRef,
  onFocusCapture,
  onBlurCapture,
  onCompositionActivity,
  onSelectionChange,
  active = true,
  value,
  hasPendingContent = false,
  readPastedImage,
  disabled,
  editorLabel = 'Message Agent',
  placeholder,
  activeFile,
  tools,
  contextUsage,
  mailbox,
  aboveInput,
  identity,
  onActivateSemanticReference,
  commands = [],
  skills = [],
  references = [],
  onSelectSuggestion,
  onSuggestionApplied,
  suggestionListLabel,
  completionConfig,
  onCompletionQuery,
  completionFeedback,
  submitLabel,
  enterActionLabel,
  submitHint,
  feedback,
  postureTool,
  configurationTool,
  onChange,
  onSubmit,
  onQueue,
  onInterrupt,
  onReferenceActiveFile,
  onAttach,
  onPasteImage,
  onDropFiles,
  preparingImage = false,
  insertionRef,
  onHistoryRecall,
  historyNavigation,
  promptKeywords = []
}: AgentComposerProps) {
  const hasContent = Boolean(value.trim()) || hasPendingContent
  const canSubmit = !disabled && !preparingImage && !!onSubmit && hasContent
  const sendLabel = submitLabel ?? 'Send'
  const referenceTools = <>
          {onAttach ? <ComposerReferenceTool disabled={disabled} onSelect={onAttach}
            label="Reference files for the Agent to read" /> : null}
          {/* A shortcut to the file already open, not a second way to attach — so it appears only
              when there is one, rather than sitting permanently greyed out. */}
          {activeFile && onReferenceActiveFile ? (
            <button
              type="button"
              className="composer-tool"
              disabled={disabled}
              onClick={onReferenceActiveFile}
              aria-label={`Reference ${activeFile}`} title={`Reference ${activeFile}`}
            >
              <SemanticIcon name="action.mention" size={14} /> <span className="composer-tool__label">{activeFile.split('/').at(-1)}</span>
            </button>
          ) : null}
  </>
  const interruptButton = onInterrupt ? <button type="button" className="composer-send composer-send--working"
    disabled={disabled} onClick={onInterrupt} aria-label="Interrupt the current turn" title="Interrupt the current reply. Keep this session.">
    <SemanticIcon name="conversation.interrupt-turn" size={16} aria-hidden="true" />
  </button> : null
  const sendButton = !onInterrupt || hasContent ? <button type="button" className="composer-send"
    disabled={!canSubmit} onClick={onSubmit} aria-label={sendLabel} title={submitLabel ?? (onInterrupt ? 'Send now' : sendLabel)}>
    <SemanticIcon name="conversation.send-draft" size={16} aria-hidden="true" />
  </button> : null
  const sendOptions = enterActionLabel && onQueue && canSubmit ? <DropdownMenu.Root modal={false}>
    <DropdownMenu.Trigger asChild>
      <button type="button" className="composer-send composer-send--options" aria-label="Send options" title="Send options">
        <SemanticIcon name="control.select-open" size={14} aria-hidden="true" />
      </button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="agent-dropdown-menu--action-list" aria-label="Send options" align="end" side="top" sideOffset={4} collisionPadding={8}>
        <DropdownMenu.Item className="agent-dropdown-menu__action" onSelect={onSubmit}>{submitLabel ?? 'Send now'}</DropdownMenu.Item>
        <DropdownMenu.Item className="agent-dropdown-menu__action" onSelect={onQueue}>{enterActionLabel}</DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root> : null

  return (
    <>
    {typeof aboveInput === 'function' ? aboveInput(value) : aboveInput}
    <div ref={surfaceRef} onFocusCapture={onFocusCapture} onBlurCapture={onBlurCapture} className="composer" data-agent-composer="true" data-has-content={hasContent || undefined} title={submitHint}>
      {/* The maintained editor owns composition, selection and undo; the host owns the draft. */}
      <ComposerCompletionEditor
        active={active}
        aria-label={editorLabel}
        {...(submitHint ? { 'aria-description': submitHint } : {})}
        {...(insertionRef ? { insertionRef } : {})}
        disabled={disabled}
        value={value}
        {...(historyNavigation ? { historyNavigation } : {})}
        onValueChange={onChange}
        {...(onCompositionActivity ? { onCompositionActivity } : {})}
        {...(onSelectionChange ? { onSelectionChange } : {})}
        commands={commands} skills={skills} references={references} promptKeywords={promptKeywords}
        {...(completionConfig ? { completionConfig } : {})}
        {...(onCompletionQuery ? { onCompletionQuery } : {})}
        {...(completionFeedback ? { completionFeedback } : {})}
        {...(onSelectSuggestion ? { onSelectSuggestion } : {})}
        {...(onSuggestionApplied ? { onSuggestionApplied } : {})}
        {...(suggestionListLabel ? { suggestionListLabel } : {})}
        onKeyDown={(event, caret, selectionEmpty, suggestionsOpen) => {
          // Enter and Cmd/Ctrl+Enter reuse the host’s queue and submit intents. Interrupt has its own control.
          // IME candidate confirmation also arrives as Enter. Let the IME commit first; otherwise the
          // composer submits the pre-conversion draft and the user sees missing/replaced characters in
          // the Agent conversation (#609). 判据必须走 SSOT 的四路谓词：此前这里手抄了两路
          // (`nativeEvent?.isComposing || keyCode === 229`)，漏掉顶层 `isComposing` 与
          // `nativeEvent.keyCode`。只标记那两路的输入法照旧会把半转换草稿提交上去。
          // Candidates retain their own scope after moving focus out of the editor.
          const shortcut = matchComposerShortcut(event)
          if ((shortcut === 'message-tool.previous' || shortcut === 'message-tool.next') && selectionEmpty &&
            !suggestionsOpen && onHistoryRecall) {
            if (onHistoryRecall(shortcut === 'message-tool.previous' ? 'older' : 'newer', value, caret) !== null) event.preventDefault()
            return
          }
          // 两个 Enter 意图，绝不能互相退化（interaction SSOT「Cmd+Enter 直接 steer」）：
          // Bare Enter follows the parent's queue intent, including a pending interaction. Stop is
          // a separate action and must not decide whether a waiting/blocked Agent can retain a draft.
          // Cmd/Ctrl+Enter follows immediate submission when available; Shift+Enter and IME stay editing.
          if (preparingImage && (shortcut === 'message-tool.send' || shortcut === 'message-tool.send-immediately')) {
            event.preventDefault()
            return
          }
          if (shortcut === 'message-tool.send' && onQueue && hasContent) {
            event.preventDefault()
            onQueue()
            return
          }
          if ((shortcut === 'message-tool.send' || shortcut === 'message-tool.send-immediately') && canSubmit) {
            event.preventDefault()
            onSubmit?.()
          }
        }}
        {...(readPastedImage ? { readPastedImage } : {})}
        {...(onPasteImage ? { onPasteImage } : {})}
        {...(onDropFiles ? { onDropFiles } : {})}
        preparingImage={preparingImage}
        {...(onActivateSemanticReference ? { onActivateReference: onActivateSemanticReference } : {})}
        placeholder={placeholder}
      />
      <div className="composer__toolbar">
        <div className="composer__tool-strip" onFocusCapture={(event) => {
          // Keep keyboard focus inside this scroll strip without moving the editor or terminal.
          const strip = event.currentTarget
          if (strip.contains(event.target)) {
            const viewport = strip.getBoundingClientRect(), focused = event.target.getBoundingClientRect()
            if (focused.left < viewport.left) strip.scrollLeft += focused.left - viewport.left
            else if (focused.right > viewport.right) strip.scrollLeft += focused.right - viewport.right
          }
        }}>
          {typeof tools === 'function' ? tools(referenceTools) : <>{tools}{referenceTools}</>}
          {/* Absence hides: only a Provider that declared an addressable posture control renders this,
              and only while the composer can write to the live process. */}
          {postureTool}
        </div>
        <div className="composer__session-strip">
          {identity || configurationTool || contextUsage ? (
            <div className="composer-session-controls" role="group" aria-label="Session controls">
              {identity}{configurationTool}{contextUsage}
            </div>
          ) : null}
          {mailbox || (interruptButton && sendButton) || sendOptions ? (
            <div className="composer__delivery-actions" role="group" aria-label="Message actions">
              {mailbox}{interruptButton}{sendOptions}{sendButton}
            </div>
          ) : interruptButton ?? sendButton}
        </div>
      </div>
      {feedback}
    </div>
    </>
  )
}
