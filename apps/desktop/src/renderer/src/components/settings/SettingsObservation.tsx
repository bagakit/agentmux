import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

const WindowVisibility = createContext<boolean | null>(null)
export const settingsObservationIntervalMs = 15_000

function useDocumentVisibility(enabled: boolean) {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden')
  useEffect(() => {
    if (!enabled) return
    const update = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', update)
    update()
    return () => document.removeEventListener('visibilitychange', update)
  }, [enabled])
  return visible
}

export function SettingsObservationFrame({ children }: { children: ReactNode }) {
  const visible = useDocumentVisibility(true)
  return <WindowVisibility.Provider value={visible}>{children}</WindowVisibility.Provider>
}

export function useSettingsObservationActive(active: boolean) {
  const windowVisible = useContext(WindowVisibility)
  const documentVisible = useDocumentVisibility(active && windowVisible === null)
  return active && (windowVisible ?? documentVisible)
}

/** Start the next interval after settlement so a slow observation is never superseded by the timer. */
export function useSettingsObservation(active: boolean, observe: (signal: AbortSignal) => Promise<unknown>) {
  const [reading, setReading] = useState(false)
  const refresh = useRef<() => void>(() => {})
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    let pending = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const start = () => {
      if (pending || controller.signal.aborted) return
      clearTimeout(timer)
      pending = true
      setReading(true)
      const finish = () => {
        if (controller.signal.aborted) return
        pending = false
        setReading(false)
        timer = setTimeout(start, settingsObservationIntervalMs)
      }
      void Promise.resolve().then(() => {
        if (!controller.signal.aborted) return observe(controller.signal)
      }).then(finish, finish)
    }
    refresh.current = start
    start()
    return () => {
      refresh.current = () => {}
      controller.abort()
      clearTimeout(timer)
      setReading(false)
    }
  }, [active, observe])
  return { reading, refresh: () => refresh.current() }
}

export function SettingsRefreshButton({ label, reading, onRefresh, className, accessibleLabel }: {
  label: string
  reading: boolean
  onRefresh: () => void
  className?: string
  accessibleLabel?: string
}) {
  return <Button type="button" className={className} aria-label={accessibleLabel} aria-busy={reading}
    data-settings-observation-refresh aria-disabled={reading} title={reading ? 'Reading…' : undefined} onClick={() => { if (!reading) onRefresh() }}>
    <SemanticIcon name={reading ? 'status.loading' : 'action.refresh'} size={14} animation={reading ? 'spin' : 'none'} aria-hidden="true" />
    {label}
  </Button>
}
