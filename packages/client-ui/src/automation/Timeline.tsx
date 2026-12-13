import { useEffect, useState } from 'react'
import type { Row } from '@agentmux/automation'
import { rowKey, ruleReference, type Display } from './display.js'

/** Local display time only. The Host remains the only owner of eligibility and delivery. */
export function useDisplayTime() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    function update() {
      clearTimeout(timer)
      if (document.hidden) return
      const at = Date.now()
      setNow((previous) => (Math.floor(previous / 60_000) === Math.floor(at / 60_000) ? previous : at))
      timer = setTimeout(update, 60_000 - (at % 60_000))
    }
    update()
    document.addEventListener('visibilitychange', update)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  return now
}

type Stop = Row & { nextEligibleAt: number }
export function Timeline({
  display,
  now,
  upcoming,
  repeated,
  onChoose,
  partial,
}: {
  display: Display
  now: number
  upcoming: readonly Stop[]
  repeated: ReadonlySet<string>
  onChoose(row: Row): void
  partial: boolean
}) {
  const { t, stamp, relative } = display
  const [hover, setHover] = useState<string>()
  const [focus, setFocus] = useState<string>()
  const stops = upcoming.slice(0, 3)
  const current = stops.find((row) => rowKey(row) === (hover ?? focus))
  const heading = t('Upcoming checks', '接下来的检查')
  return (
    <section className="aw-time" aria-label={heading}>
      {stops.length ? (
        <>
          {/* Keep a single text node. Removing a hint during Tab can trigger the dialog's lost-focus recovery. */}
          <h3>{current ? heading + ' · ' + relative(current.nextEligibleAt, now) : heading}</h3>
          <div className="aw-stops">
            {stops.map((row) => {
              const key = rowKey(row)
              const when = stamp(row.nextEligibleAt, now)
              const reference = repeated.has(row.title) ? ruleReference(row) : undefined
              const label = [reference, row.target.label].filter(Boolean).join(' · ')
              const description = [row.title, label, row.ref.hostId].join(' · ')
              return (
                <button
                  key={key}
                  type="button"
                  className="aw-stop"
                  title={description}
                  aria-label={when + ' · ' + description}
                  onMouseEnter={() => setHover(key)}
                  onMouseLeave={() => setHover(undefined)}
                  onFocus={() => {
                    setHover(undefined)
                    setFocus(key)
                  }}
                  onBlur={() => setFocus(undefined)}
                  onClick={() => onChoose(row)}
                >
                  <time dateTime={new Date(row.nextEligibleAt).toISOString()}>{when}</time>
                  <b>{row.title}</b>
                  <small>{label}</small>
                </button>
              )
            })}
          </div>
        </>
      ) : (
        <p>
          {partial
            ? t('No confirmed times in the loaded range.', '当前读取范围内暂无可确认的时间。')
            : t('No upcoming times in this view.', '当前范围没有已知的下次检查时间。')}
        </p>
      )}
    </section>
  )
}
