import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const renderer = join(import.meta.dirname, '..', 'src', 'renderer', 'src')
const sessionPane = readFileSync(join(renderer, 'components', 'SessionPane.tsx'), 'utf8')
const terminalView = readFileSync(join(renderer, 'components', 'TerminalView.tsx'), 'utf8')
const terminalCss = readFileSync(join(renderer, 'styles', 'terminal.css'), 'utf8')
const agentCss = readFileSync(join(renderer, 'styles', 'agent.css'), 'utf8')

describe('terminal content and input layers', () => {
  it('keeps PTY output in a bounded canvas and keeps one Agent identity above the native view and an independent terminal-mode input', () => {
    expect(sessionPane).toContain('className="agent-terminal-stage"')
    expect(terminalView).toContain('className={`terminal-view__xterm ${hydrating ? \'terminal-view__xterm--hydrating\' : \'\'}`}')
    expect(sessionPane).toContain("data-input-surface={session.kind === 'agent' && viewMode === 'terminal' ? 'terminal' : 'activity'}")
    expect(sessionPane).toContain('<AgentRegionHeader')
    expect(sessionPane).not.toContain('className="agent-input-stack__rail"')
    expect(sessionPane).toContain('Agent input')
    expect(sessionPane).toContain('agentInputIdentity')
    expect(sessionPane).toContain('sessionId={session.id}')
    const identity = readFileSync(join(renderer, 'components', 'AgentRegionHeader.tsx'), 'utf8')
    expect(identity).toContain('className="agent-region-header"')
    expect(identity).toContain("${sessionKind === 'agent' ? 'Session' : 'Terminal'} ${sessionId}")
  })

  it('pins the geometry and separation rules that prevent terminal output from colliding with the composer', () => {
    expect(terminalCss).toContain('.terminal-view { position: relative; width: 100%; height: 100%; overflow: hidden; }')
    expect(terminalCss).toContain('min-height: 0')
    expect(agentCss).toContain('.agent-terminal-stage { position: relative; width: 100%; height: 100%; overflow: hidden; }')
    expect(agentCss).toContain(".agent-input-stack[data-input-surface='terminal']")
    expect(agentCss).toContain('border-top: 1px solid var(--line-soft)')
    expect(agentCss).toContain(".agent-input-stack[data-input-surface='terminal'] .composer")
  })

  it('does not couple the shared terminal layer to a provider name or branded terminal copy', () => {
    const terminalStart = sessionPane.indexOf('<div className="agent-terminal-stage">', sessionPane.indexOf('<div ref={bodyRef}'))
    const activityStart = sessionPane.indexOf('{presentedActivity}', terminalStart)
    const inputStart = sessionPane.indexOf('<div\n          className="agent-input-stack"')
    expect(terminalStart).toBeGreaterThan(-1)
    expect(activityStart).toBeGreaterThan(terminalStart)
    expect(inputStart).toBeGreaterThan(activityStart)
    const terminalLayer = sessionPane.slice(terminalStart, activityStart)
    const inputLayer = sessionPane.slice(inputStart)
    expect(terminalLayer).toContain('<TerminalView')
    expect(inputLayer).toContain('<PaneAgentComposer')
    const renderedLayer = `${terminalLayer}\n${inputLayer}\n${terminalCss}\n${agentCss}`
    expect(renderedLayer).not.toMatch(/\b(?:codex|claude|trae|hermes)\b/i)
  })
})
