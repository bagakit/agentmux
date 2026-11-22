import { useLayoutEffect, useRef, useState } from 'react'
import type { PersonalLinkTitleReader } from '../platform.js'

type TitleReading = { url: string; pending: true } | { url: string; title: string } | { url: string; issue: string }

/** This reader only starts in the input or link action. A hidden or replaced owner releases its projection. */
export function useLinkTitlePreview(reader: PersonalLinkTitleReader | undefined, active: boolean, scope: string) {
  const [reading, setReading] = useState<TitleReading | null>(null)
  const current = useRef<object | null>(null)
  function dismiss() { current.current = null; setReading(null) }
  useLayoutEffect(() => {
    if (current.current || reading) dismiss()
    return () => { current.current = null }
  }, [reader, active, scope])

  function read(url: string): boolean {
    if (!active || !reader?.matches(url)) return false
    const request = {}
    current.current = request
    setReading({ url, pending: true })
    void reader.read(url).then(result => {
      if (current.current === request) setReading({ url, ...result })
    }, () => {
      if (current.current === request) setReading({ url, issue: 'Could not read the document title.' })
    })
    return true
  }
  return { read, reading: active && reader ? reading : null, dismiss }
}
