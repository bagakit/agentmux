import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ComposerSuggestion } from '@agentmux/client-ui/components/AgentComposer'
import { composerChoiceReadingProps } from '@agentmux/client-ui/composer-choice-reading'
import { matchingComposerCommandGroups } from '@agentmux/client-ui/composer-command-candidates'
import { semanticReferenceKind } from '@agentmux/client-ui/composer-semantic-reference'
import { composerSkillId, matchingComposerSkills } from '@agentmux/client-ui/composer-skill-candidates'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentSkill } from '@agentmux/core'
import type { SessionViewMode } from '../lib/session-state'
import { SearchChoiceDialog, SearchChoiceOption } from '@agentmux/client-ui/widgets/search-choice'
import { SemanticIcon } from './semantic-icons'
import { ComposerMaterialsTool } from './ComposerMaterialsTool'
import type { ComposerMaterialContext } from '../lib/use-composer-materials'
import { useAppStore } from '../store'
import { MESSAGE_TOOL_INITIAL_LAYOUT_DEFAULT } from '../../../shared/contracts'
import { SCREENSHOT_SHORTCUTS } from '../../../shared/screenshot-shortcut'
import { formatChord } from '../lib/shortcut-cheat-sheet'
import { isMacPlatform } from '../lib/host-platform'
import { skillChoices, type ComposerSkillDirectory } from '../lib/use-composer-candidates'

import { ComposerLayoutToggle, type ComposerToolPhase as ToolDockPhase } from '@agentmux/client-ui/components/ComposerLayoutToggle'

const ThemeObjectConversationsIcon = semanticIconComponent('object.conversations')
const ThemeObjectTerminalIcon = semanticIconComponent('object.terminal')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionCaptureIcon = semanticIconComponent('action.capture')

const composerBoundary = (trigger: HTMLButtonElement) => trigger.closest('[data-workbench-region-id]')

export { nextToolDockPhase } from '@agentmux/client-ui/components/ComposerLayoutToggle'

export function AgentComposerTools({ active = true, disabled, commands, skillDirectory, loadSkills, onChooseSkill, onCommand, onCapture, runAction, referenceTools, materialPicker, layoutControl = true, viewMode, onViewModeChange }: {
  /** Skip only never-presented DOM; hooks and every previously shown tool stay mounted. */
  active?: boolean
  disabled: boolean
  layoutControl?: boolean
  viewMode?: SessionViewMode
  onViewModeChange?: (mode: SessionViewMode) => void
  commands: readonly ComposerSuggestion[]
  referenceTools?: ReactNode
  materialPicker?: { context: ComposerMaterialContext; onPick(item: ComposerSuggestion): void }
  skillDirectory: ComposerSkillDirectory | null
  loadSkills(): Promise<AgentSkill[]>
  onChooseSkill(skill: AgentSkill): void
  onCommand(text: string, item: ComposerSuggestion): void
  onCapture?: (mode?: import('../../../shared/screenshot-source').ScreenshotCaptureMode, options?: import('../../../shared/screenshot-source').ScreenshotCaptureOptions) => Promise<void>
  runAction(action: () => void | Promise<void>, source?: string): Promise<void>
}) {
  const skills = skillDirectory?.value ?? []
  const loading = skillDirectory?.loading
  const error = skillDirectory?.error
  const hasKnownSkills = skills.length > 0
  const [capturing, setCapturing] = useState(false)
  const discovery = useRef(0)
  useEffect(() => () => { discovery.current++ }, [])
  const [phase, setMode] = useState<ToolDockPhase>(() =>
    (useAppStore.getState().config?.messageToolInitialLayout ?? MESSAGE_TOOL_INITIAL_LAYOUT_DEFAULT) === 'two-line' ? 'current' : 'collapsed')
  const mode = layoutControl ? phase : 'current'
  async function discoverSkills() {
    const request = ++discovery.current
    // Closing the menu withdraws this opener’s feedback. The directory owns its read.
    try { await loadSkills() } catch (cause) {
      if (request === discovery.current) throw cause
    }
  }

  function refreshSkills() {
    // A retained directory shows its own refresh and retry beside the original choices.
    if (hasKnownSkills) void loadSkills().catch(() => {})
    else void runAction(discoverSkills, 'skills-discovery')
  }

  async function capture(mode?: import('../../../shared/screenshot-source').ScreenshotCaptureMode, options?: import('../../../shared/screenshot-source').ScreenshotCaptureOptions) {
    setCapturing(true)
    try { await onCapture?.(mode, options) }
    finally { setCapturing(false) }
  }

  const presented = useRef(false)
  if (active !== false) presented.current = true
  if (!presented.current) return null

  return <span className="composer-tools" data-mode={mode}>
    {layoutControl || viewMode && onViewModeChange ? <span className="composer-tool-group" role="group" aria-label="View and input layout">
    {viewMode && onViewModeChange ? <span className="composer-tool-view-switch">
      <button
        type="button"
        className="composer-tool composer-tool--view-toggle"
        aria-label={viewMode === 'terminal' ? 'Show Activity' : 'Show Terminal'}
        title={viewMode === 'terminal' ? 'Show Activity' : 'Show Terminal'}
        onClick={() => onViewModeChange(viewMode === 'terminal' ? 'activity' : 'terminal')}
      >
        {viewMode === 'terminal' ? <ThemeObjectConversationsIcon size={14} /> : <ThemeObjectTerminalIcon size={14} />}
      </button>
    </span> : null}
    {layoutControl ? <ComposerLayoutToggle phase={mode} onChange={setMode} /> : null}
    </span> : null}
    {mode !== 'collapsed' && <>
    <span className="composer-tool-group" role="group" aria-label="Skills, commands and references">
    <SearchChoiceDialog label="Skills" searchLabel="Find skills" clearLabel="Clear skills search" previewOnHover
      boundary={composerBoundary} presented={active}
      trigger={<button type="button" className="composer-tool" disabled={disabled} aria-label="Choose a skill" title="Choose a skill">
        <SemanticIcon name="object.skill" size={14} /><span className="composer-tool__label">Skills</span>
      </button>} onOpenChange={open => { if (open) refreshSkills(); else discovery.current++ }}>
      {(query, choose) => {
        const matchingSkills = matchingComposerSkills(skills, query)
        return <>
        <p className="search-choice__hint">Choose a skill to reference</p>
        {loading ? <div className="search-choice__hint" role="status">{hasKnownSkills ? 'Refreshing skills…' : 'Loading skills…'}</div> : null}
        {error ? <div className="search-choice__hint">
          <span role="status">{hasKnownSkills ? 'Showing previously read skills. ' : ''}{error}</span>
          {hasKnownSkills && <> <Button onClick={refreshSkills} aria-label="Retry skill refresh">Retry</Button></>}
        </div> : null}
        {!hasKnownSkills && !loading && !error ? <div className="search-choice__hint" role="status">No skills found in this Agent’s skill folders.</div> : null}
        {skillChoices(matchingSkills, 'picker').map(({ skill, description, contextLabel }) =>
          <SearchChoiceOption key={composerSkillId(skill)} disabled={disabled} {...composerChoiceReadingProps([skill.name, contextLabel, description].filter(Boolean).join('\n'))} onClick={() => choose(() => { void runAction(() => onChooseSkill(skill)) })}>
            <SemanticIcon name={semanticReferenceKind(skill.path) === 'component' ? 'object.component' : 'object.skill'} size={13} />
            <span><span data-choice-reading=""><span>{skill.name}{contextLabel && ` · ${contextLabel}`}</span></span>
              <small data-choice-reading=""><span>{description}</span></small></span>
          </SearchChoiceOption>)}
        {hasKnownSkills && !loading && !error && !matchingSkills.length ? <div className="search-choice__hint" role="status">No matching skills.</div> : null}
        </>
      }}
    </SearchChoiceDialog>
    {commands.length ? <SearchChoiceDialog label="Commands" searchLabel="Find commands" clearLabel="Clear commands search" previewOnHover
      boundary={composerBoundary} presented={active}
      trigger={<button type="button" className="composer-tool" disabled={disabled} aria-label="Choose a command" title="Choose a command">
        <SemanticIcon name="object.subcommand" size={14} /><span className="composer-tool__label">Commands</span>
      </button>}>
      {(query, choose) => {
        const groups = matchingComposerCommandGroups(commands, query)
        return <>
        {[...groups].map(([group, choices]) => <div className="composer__suggestion-group" role="group" aria-label={group || 'Commands'} key={group}>
          {groups.size > 1 ? <h4>{group || 'Commands'}</h4> : null}
          {choices.map(command => <SearchChoiceOption key={command.id ?? command.text} disabled={disabled} {...composerChoiceReadingProps(`${command.label ?? command.text}\n${command.description}`)} onClick={() => choose(() => { void runAction(() => onCommand(command.text, command)) })}>
            <SemanticIcon name="object.subcommand" size={13} /><span><span data-choice-reading=""><span>{command.label ?? command.text}</span></span><small data-choice-reading=""><span>{command.description}</span></small></span>
          </SearchChoiceOption>)}
        </div>)}
        {!groups.size ? <div className="search-choice__hint" role="status">No matching commands.</div> : null}
        </>
      }}
    </SearchChoiceDialog> : null}
    {materialPicker ? <>
      <ComposerMaterialsTool {...materialPicker} presented={active} disabled={disabled} />
      <span className="composer-file-shortcuts">{referenceTools}</span>
    </> : referenceTools}
    </span>
    {onCapture ? <span className="composer-tool-group"><button type="button" className="composer-tool" disabled={disabled || capturing}
      aria-label="Capture a screen region" title={isMacPlatform() ? `Capture a screen region (${SCREENSHOT_SHORTCUTS.map(binding => `${formatChord(binding.chord, true).join('')} ${binding.background === 'included' ? 'includes' : 'hides'} AgentMux`).join(' · ')} · system-wide)` : 'Capture a screen region'} onClick={() => { void runAction(() => capture(), 'capture') }}>{capturing ? <ThemeStatusLoadingIcon size={14} animation="spin" /> : <ThemeActionCaptureIcon size={14} />} <span className="composer-tool__label">Capture</span></button></span> : null}
    </>}
  </span>
}
