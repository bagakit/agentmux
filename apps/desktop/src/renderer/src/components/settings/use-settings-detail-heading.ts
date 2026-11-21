import { createContext, useCallback, useContext, useLayoutEffect, useRef } from 'react'
import type { SettingsDetailHeading, SettingsDetailHeadingChange } from './settings-catalog'

export const SettingsDetailHeadingContext = createContext<SettingsDetailHeadingChange | undefined>(undefined)

/** Publish the active pane's heading without tying its editor to header renders. */
export function useSettingsDetailHeading(heading: SettingsDetailHeading | null): boolean {
  const report = useContext(SettingsDetailHeadingContext)
  const back = useRef(heading?.onBack)
  back.current = heading?.onBack
  const onBack = useCallback(() => back.current?.(), [])
  const { title, description, backLabel, focusTitle } = heading ?? {}
  useLayoutEffect(() => {
    if (!report || title === undefined || backLabel === undefined) return
    report({ title, description, backLabel, onBack, focusTitle })
    return () => report(null)
  }, [report, title, description, backLabel, onBack, focusTitle])
  return Boolean(report && heading)
}
