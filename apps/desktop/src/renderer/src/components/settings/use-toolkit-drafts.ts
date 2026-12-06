import { useEffect, useMemo, useRef, useState } from 'react'
import { AgentMuxError, TOOLKIT_WORKSPACE_PATH_ERROR_DETAIL, type ToolkitToolConfiguration, type ToolkitInlineToolConfiguration, type ToolkitPackageConfiguration, type ToolkitConfigurationFields, type ToolkitConfigurationChanges, type ToolkitToolFields, type ToolkitPackageFields } from '@agentmux/core/control'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { configValuesEqual } from '../../../../shared/config-edit'

const inlineFields = ['mode', 'name', 'icon', 'enabled', 'autoStart', 'statusBar', 'showStatusMetric', 'workspacePath', 'script', 'args', 'actions', 'display'] as const
const packageFields = ['kind', 'packagePath', 'enabled', 'autoStart', 'statusBar', 'showStatusMetric', 'workspacePath', 'args'] as const
const fieldsFor = (value: ToolkitConfigurationFields) => 'kind' in value ? packageFields : inlineFields
function fieldValue(value: ToolkitConfigurationFields, key: string): unknown {
  if (key === 'autoStart') return value.autoStart ?? true
  if (key === 'showStatusMetric') return value.showStatusMetric ?? false
  return Object.getOwnPropertyDescriptor(value, key)?.value
}
function assignField(value: ToolkitConfigurationFields, key: string, source: ToolkitConfigurationFields) {
  if ((key === 'mode' || key === 'actions' || key === 'display' || key === 'showStatusMetric') && !Object.hasOwn(source, key)) Reflect.deleteProperty(value, key)
  else Object.assign(value, { [key]: fieldValue(source, key) })
}
type SaveState = 'idle' | 'saving' | 'saved' | 'error'
export type ToolkitDraft<F extends ToolkitConfigurationFields = ToolkitConfigurationFields, C extends ToolkitToolConfiguration = ToolkitToolConfiguration> = { pausedDisplay?: ToolkitToolFields['display']; value: F; expected: C | null; saving: boolean; state: SaveState; error: string; errorField: 'workspacePath' | null; missing: boolean }
export type ToolkitDraftWriter = {
  add(id: string, value: ToolkitConfigurationFields): Promise<ToolkitToolConfiguration>
  update(id: string, changes: ToolkitConfigurationChanges, expected: ToolkitConfigurationChanges): Promise<ToolkitToolConfiguration>
}
export function isPackageDraft(entry: ToolkitDraft): entry is ToolkitDraft<ToolkitPackageFields, ToolkitPackageConfiguration> { return 'kind' in entry.value && entry.value.kind === 'package' }
export function isInlineDraft(entry: ToolkitDraft): entry is ToolkitDraft<ToolkitToolFields, ToolkitInlineToolConfiguration> { return !('kind' in entry.value) }
export function toolkitFields(tool: ToolkitConfigurationFields): ToolkitConfigurationFields {
  const metric = tool.showStatusMetric === undefined ? {} : { showStatusMetric: tool.showStatusMetric }
  if ('kind' in tool) return { kind: 'package', packagePath: tool.packagePath, enabled: tool.enabled, autoStart: tool.autoStart ?? true, statusBar: tool.statusBar, ...metric, workspacePath: tool.workspacePath, args: [...tool.args] }
  return { ...(tool.mode ? { mode: tool.mode } : {}), name: tool.name, icon: tool.icon, enabled: tool.enabled, autoStart: tool.autoStart ?? true, statusBar: tool.statusBar, ...metric, workspacePath: tool.workspacePath, script: tool.script, args: [...tool.args], ...(tool.display ? { display: { ...tool.display, args: [...tool.display.args] } } : Object.hasOwn(tool, 'display') ? { display: null } : {}), ...(tool.actions ? { actions: tool.actions.map(action => ({ ...action, args: [...action.args] })) } : {}) }
}
export function toolkitDraftDirty(entry: ToolkitDraft): boolean {
  return entry.expected === null || fieldsFor(entry.value).some(key => !configValuesEqual(fieldValue(entry.value, key), fieldValue(entry.expected!, key)))
}
function clean(tool: ToolkitToolConfiguration): ToolkitDraft {
  return { value: toolkitFields(tool), expected: tool, saving: false, state: 'idle', error: '', errorField: null, missing: false }
}
function reconcile(entry: ToolkitDraft, saved: ToolkitToolConfiguration | undefined): ToolkitDraft | undefined {
  if (entry.saving) return entry
  if (!saved) return entry.expected === null ? entry : toolkitDraftDirty(entry) ? { ...entry, missing: true } : undefined
  if ('kind' in saved !== ('kind' in entry.value)) return { ...entry, missing: true }
  if (!entry.expected) return entry // A colliding externally-created ID must still fail add.
  const value = { ...entry.value }, expected = { ...entry.expected, revision: saved.revision }
  for (const key of fieldsFor(entry.value)) if (configValuesEqual(fieldValue(entry.value, key), fieldValue(entry.expected, key))) {
    assignField(value, key, saved); assignField(expected, key, saved)
  }
  return { ...entry, value, expected, missing: false }
}

/** A captured save acknowledges one entity. Other authored tools and later keystrokes stay dirty. */
export function useToolkitDrafts(saved: readonly ToolkitToolConfiguration[]) {
  const committed = useMemo(() => new Map(saved.map(tool => [tool.id, tool])), [saved])
  const latest = useRef(committed)
  latest.current = committed
  const pending = useRef(new Set<string>())
  const [entries, setEntries] = useState<Record<string, ToolkitDraft>>(() => Object.fromEntries(saved.map(tool => [tool.id, clean(tool)])))
  useEffect(() => {
    setEntries(current => {
      const next: Array<[string, ToolkitDraft]> = []
      for (const id of new Set([...Object.keys(current), ...committed.keys()])) {
        const entry = Object.hasOwn(current, id) ? reconcile(current[id]!, committed.get(id)) : clean(committed.get(id)!)
        if (entry) next.push([id, entry])
      }
      return Object.fromEntries(next)
    })
  }, [committed])
  function edit(id: string, patch: ToolkitConfigurationChanges) {
    setEntries(current => {
      const entry = current[id]
      if (!Object.hasOwn(current, id) || !entry) return current
      const value = Object.assign(toolkitFields(entry.value), patch)
      const pausedDisplay = 'mode' in patch && patch.mode === 'tui' ? null
        : 'display' in patch && patch.display === null && !('kind' in entry.value) ? entry.value.display
        : entry.pausedDisplay
      const changed = { ...entry, value, pausedDisplay, state: entry.saving ? 'saving' as const : 'idle' as const }
      const source = committed.get(id)
      // A durable reply can precede its React publication. Do not undo it with older props.
      return { ...current, [id]: source && source.revision === entry.expected?.revision ? reconcile(changed, source) ?? changed : changed }
    })
  }
  function saveFor(id: string) {
    const entry = entries[id]!
    async function run(operation: () => Promise<void>): Promise<boolean> {
      if (pending.current.has(id)) return false
      pending.current.add(id)
      setEntries(current => ({ ...current, [id]: { ...current[id]!, saving: true, state: 'saving', error: '', errorField: null } }))
      try {
        await operation()
        setEntries(current => {
          const finished: ToolkitDraft = { ...current[id]!, saving: false, state: 'saved', error: '', errorField: null }
          return { ...current, [id]: finished }
        })
        return true
      } catch (cause) {
        setEntries(current => {
          const finished: ToolkitDraft = { ...current[id]!, saving: false, state: 'error', error: presentError(cause),
            errorField: cause instanceof AgentMuxError && cause.detail === TOOLKIT_WORKSPACE_PATH_ERROR_DETAIL ? 'workspacePath' : null }
          return { ...current, [id]: reconcile(finished, latest.current.get(id)) ?? finished }
        })
        return false
      } finally {
        pending.current.delete(id)
      }
    }
    return { state: entry.state, error: entry.error, errorField: entry.errorField, saving: entry.saving, run }
  }
  async function save(id: string, writer: ToolkitDraftWriter): Promise<boolean> {
    const captured = entries[id]!
    if (!captured || captured.saving || !toolkitDraftDirty(captured)) return false
    const submitted = toolkitFields(captured.value)
    return saveFor(id).run(async () => {
      const changes: ToolkitConfigurationChanges = {}, expected: ToolkitConfigurationChanges = {}
      if (captured.expected) for (const key of fieldsFor(submitted)) if (!configValuesEqual(fieldValue(submitted, key), fieldValue(captured.expected, key))) {
        Object.assign(changes, { [key]: fieldValue(submitted, key) }); Object.assign(expected, { [key]: key === 'mode' ? fieldValue(captured.expected, key) ?? 'script' : key === 'actions' ? fieldValue(captured.expected, key) ?? [] : key === 'display' ? fieldValue(captured.expected, key) ?? null : fieldValue(captured.expected, key) })
      }
      const accepted = captured.expected ? await writer.update(id, changes, expected) : await writer.add(id, submitted)
      setEntries(current => {
        const value = { ...current[id]!.value }, baseline = { ...accepted }
        for (const key of fieldsFor(submitted)) {
          if (configValuesEqual(fieldValue(value, key), fieldValue(submitted, key))) {
            assignField(value, key, accepted)
          } else if (captured.expected && !Object.hasOwn(changes, key)) {
            // A sibling save cannot acknowledge input first authored while it was pending.
            assignField(baseline, key, captured.expected)
          }
        }
        return { ...current, [id]: { ...current[id]!, value, expected: baseline, missing: false } }
      })
    })
  }
  function add(id: string, value: ToolkitConfigurationFields) {
    setEntries(current => ({ ...current, [id]: { value, expected: null, saving: false, state: 'idle', error: '', errorField: null, missing: false } }))
  }
  function forget(id: string) {
    setEntries(current => { const next = { ...current }; delete next[id]; return next })
  }
  return { entries, edit, add, forget, save, saveFor }
}
