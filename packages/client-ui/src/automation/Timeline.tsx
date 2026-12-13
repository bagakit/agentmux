import { memo, useEffect, useState } from 'react'
import type { Row } from '@agentmux/automation'
import { SemanticIcon as Icon } from '../theme/semantic-icon.js'
import { rowKey, type Display } from './display.js'

export const instrument = new URL('../../brand/illustrations/concepts/automation-timekeeper.png', import.meta.url).href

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

const Engraving = memo(function Engraving() {
  return (
    <g>
      <g opacity=".38">
        <ellipse rx="292" ry="94" transform="rotate(-17)" />
        <ellipse rx="310" ry="101" transform="rotate(-17)" strokeDasharray="1 5" />
        <ellipse rx="248" ry="79" transform="rotate(24)" />
        <circle r="139" strokeDasharray="1 7" />
      </g>
      <g opacity=".36">
        {Array.from({ length: 120 }, (_, i) => (
          <path key={i} transform={'rotate(' + i * 3 + ')'} d={'M0 -152v' + (i % 5 ? 3 : 8)} />
        ))}
      </g>
      {[
        [-234, 119],
        [258, -44],
        [-204, -122],
        [181, 115],
        [-273, 40],
        [110, -126],
      ].map(([x, y], i) => (
        <g key={i} transform={'translate(' + x + ' ' + y + ')'}>
          {i % 2 ? null : <path d="M0-6V6M-6 0H6" />}
          <circle r="1.5" fill="currentColor" />
        </g>
      ))}
    </g>
  )
})

type Stop = Row & { nextEligibleAt: number }
export function Timeline({
  display,
  now,
  upcoming,
  review,
  onReview,
  onChoose,
  partial,
}: {
  display: Display
  now: number
  upcoming: readonly Stop[]
  review: number
  onReview(): void
  onChoose(row: Row): void
  partial: boolean
}) {
  const { t, clock, calendar, stamp } = display
  const [hover, setHover] = useState<string>()
  const [focus, setFocus] = useState<string>()
  const [failed, setFailed] = useState(false)
  const stops = upcoming.slice(0, 3)
  const current = stops.find((row) => rowKey(row) === (hover ?? focus))
  const time = new Date(now)
  const minutes = current && Math.floor(current.nextEligibleAt / 60_000) - Math.floor(now / 60_000)
  const tick = minutes && minutes > 0 && minutes < 60 ? minutes : null
  return (
    <section className="aw-time" aria-label={t('Upcoming checks', '接下来的检查')}>
      <div className="aw-now">
        <span>{calendar.format(now)}</span>
        <time dateTime={time.toISOString()}>
          {clock
            .formatToParts(now)
            .map(({ type, value }, index) => (type === 'literal' ? <i key={index}>{value}</i> : value))}
        </time>
        <span className="aw-zone">{display.timeZone}</span>
        {review > 0 && (
          <button type="button" onClick={onReview} className="aw-review">
            <Icon name="status.warning" />
            {review}
            {t(' to review', ' 项需处理')}
            <Icon name="navigation.next" />
          </button>
        )}
      </div>
      <div className="aw-art" aria-hidden="true">
        <svg className="aw-orbit" viewBox="-320 -165 640 330" fill="none" stroke="currentColor" strokeWidth=".85">
          <Engraving />
          {tick && (
            <circle
              r="156"
              pathLength="60"
              transform={'rotate(' + (time.getMinutes() * 6 - 90) + ')'}
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeDasharray={tick + ' 60'}
            />
          )}
        </svg>
        {!failed && <img src={instrument} alt="" decoding="async" onError={() => setFailed(true)} />}
      </div>
      <div className="aw-upcoming">
        <h3>
          {t('Upcoming checks', '接下来的检查')}
          {tick && (
            <span>
              {' '}
              · {tick}
              {t(' min away', ' 分钟后')}
            </span>
          )}
        </h3>
        <div className="aw-stops">
          {stops.map((row) => {
            const key = rowKey(row)
            return (
              <button
                key={key}
                type="button"
                className="aw-stop"
                title={[row.title, row.target.label, row.ref.hostId].join(' · ')}
                onMouseEnter={() => setHover(key)}
                onMouseLeave={() => setHover(undefined)}
                onFocus={() => setFocus(key)}
                onBlur={() => setFocus(undefined)}
                onClick={() => onChoose(row)}
              >
                <i />
                <time dateTime={new Date(row.nextEligibleAt).toISOString()}>{stamp(row.nextEligibleAt, now)}</time>
                <span>
                  <b>{row.title}</b>
                  <small>{row.target.label}</small>
                </span>
                <Icon name="navigation.next" />
              </button>
            )
          })}
          {!stops.length && (
            <p>
              {partial
                ? t('No confirmed times in the loaded range.', '当前读取范围内暂无可确认的时间。')
                : t('No upcoming times in this view.', '当前范围没有已知的下次检查时间。')}
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
