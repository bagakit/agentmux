import { nonblank, object, type FeishuNode as Node, type FeishuProjection } from './feishu-projection.js'

export const scheduleLabels = new Map([
  ['share_calendar_event','Calendar event'], ['share_calendar','Calendar'], ['general_calendar','Calendar'],
  ['video_chat','Meeting'], ['todo','Task']
])

// Interpret only the documented time slots. Titles, identifiers and ordinary
// text may also contain long numbers and must keep their original spelling.
function instant(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') return
  const stamp = String(value).trim()
  if (/^[1-9]\d{9}(?:\d{3})?$/u.test(stamp)) return Number(stamp) * (stamp.length === 10 ? 1000 : 1)
}

const options: Intl.DateTimeFormatOptions = { year:'numeric', month:'short', day:'numeric', hour:'2-digit',
  minute:'2-digit', hourCycle:'h23', timeZoneName:'shortOffset' }

// Reuse only the last explicit zone and the host clock. Never retain arbitrary
// zones or message contents across a page. Recheck the host offsets at both
// ends so a timezone change cannot leave a stale date in the next projection.
let sourceClock: { zone:string; formatter:Intl.DateTimeFormat } | undefined
let localClock: { offsets:string; formatter:Intl.DateTimeFormat } | undefined
function formatter(zone: unknown, start: number, end: number) {
  if (nonblank(zone) && zone.length <= 80) {
    if (sourceClock?.zone === zone) return sourceClock.formatter
    try {
      sourceClock = {zone, formatter:new Intl.DateTimeFormat('en-US', {...options,timeZone:zone})}
      return sourceClock.formatter
    } catch { /* An unrecognized source zone does not invalidate a known instant. */ }
  }
  const offsets = new Date(start).getTimezoneOffset() + '/' + new Date(end).getTimezoneOffset()
  if (localClock?.offsets !== offsets) localClock = {offsets,formatter:new Intl.DateTimeFormat('en-US', options)}
  return localClock.formatter
}

function rangeText(start: number, end: number | undefined, event: Node) {
  const allDay = event.is_all_day === true
  // Native all-day dates stored at UTC midnight must not shift a day west of UTC.
  const zone = allDay && start % 86_400_000 === 0 ? 'UTC' : event.start_timezone ?? event.timezone
  const fmt = formatter(zone, start, end ?? start)
  function at(stamp: number) {
    const p = Object.fromEntries(fmt.formatToParts(stamp).map(({type,value}) => [type,value]))
    const offset = p.timeZoneName === 'GMT+0' ? 'GMT' : p.timeZoneName
    return {date:p.month+' '+p.day+', '+p.year, time:p.hour+':'+p.minute, zone:' ('+offset+')'}
  }
  const from = at(start)
  // Native all-day ends are exclusive. Step inside the last day, even on a DST boundary.
  const to = end && end > start ? at(allDay ? end - 1 : end) : undefined
  if (allDay) return 'All day · ' + from.date + (to && from.date !== to.date ? ' – ' + to.date : '')
  const text = from.date + ' · ' + from.time
  if (!to) return text + from.zone
  const offsetChanged = from.zone !== to.zone
  const separator = from.date === to.date && !offsetChanged ? '–' : ' – '
  const secondDate = from.date === to.date ? '' : to.date + ' · '
  return text + (offsetChanged ? from.zone : '') + separator + secondDate + to.time + to.zone
}

function scheduleBody(type: string, body: Node) {
  if (type === 'share_calendar_event' && object(body.calendar_event)) return body.calendar_event
  if (type === 'video_chat' && object(body.meeting_card)) return body.meeting_card
  if (type === 'general_calendar') {
    const rsvp = object(body.rsvp_card_info) && body.rsvp_card_info.basic_event_info
    return [body.event_card, rsvp, body.rsvp_comment_info].find(object) ?? body
  }
  return body
}

function places(event: Node) {
  const locations = Array.isArray(event.locations) ? event.locations : []
  const names = [event.location,...locations.map(item => object(item) ? item.name ?? item.location : item)]
  return [...new Set(names.filter(nonblank).map(name => name.trim()))].join(' · ')
}

function rooms(event: Node) {
  return Array.isArray(event.meeting_rooms) ? event.meeting_rooms.filter(nonblank).join(' · ') : ''
}

type Field = (label: string, value: string) => void
function previousValues(event: Node, field: Field) {
  const previous = event.template_card_info_for_diff
  if (!object(previous)) return
  const start = instant(previous.start_time), end = instant(previous.end_time)
  const current = instant(event.start_time ?? event.start), until = instant(event.end_time ?? event.end)
  if (start && current && (start !== current || end && until && end !== until ||
    typeof previous.is_all_day === 'boolean' && previous.is_all_day !== (event.is_all_day === true))) {
    field('Previous time',rangeText(start,end,{...previous,start_timezone:previous.start_timezone ?? previous.timezone ??
      event.start_timezone ?? event.timezone}))
  }
  if (places(previous) && places(previous) !== places(event)) field('Previous location',places(previous))
  if (rooms(previous) && rooms(previous) !== rooms(event)) field('Previous rooms',rooms(previous))
  if (typeof previous.rrule === 'string' && typeof event.rrule === 'string' && previous.rrule !== event.rrule)
    field('Changed','Recurrence')
}

function responses(info: Node, field: Field) {
  const change = info.card_change_info
  if (object(change)) {
    const changed = [['is_time_change','Time'],['is_rrule_change','Recurrence'],
      ['is_location_change','Location'],['is_resource_change','Rooms']] as const
    field('Changed',changed.filter(([key]) => change[key] === true).map(([,name]) => name).join(' · '))
  }
  if (!Array.isArray(info.attendee_rsvp_info)) return
  const names = ['pending','accepted','tentative','declined']
  const counts = [0,0,0,0]
  let partial = info.is_attendee_overflow === true
  for (const attendee of info.attendee_rsvp_info) {
    if (!object(attendee) || !/^[1-5]$/u.test(String(attendee.status))) { partial = true; continue }
    const status = Number(attendee.status)
    if (status !== 5) counts[status-1]!++
  }
  const known = counts.flatMap((count,index) => count ? [count+' '+names[index]] : [])
  field(partial ? 'Responses (partial)' : 'Responses',known.join(' · '))
}

export function projectSchedule(type: string, body: Node, out: FeishuProjection, post: (summary: Node) => void) {
  if (out.collecting) return
  const event = scheduleBody(type, body)
  const task = type === 'todo'
  const first = task ? event.due_time : event.start_time ?? event.start
  const last = task ? undefined : event.end_time ?? event.end
  const start = instant(first), end = instant(last)
  const category = scheduleLabels.get(type)!
  const summary = type === 'video_chat' ? event.topic : event.summary
  const heading = [summary, event.title, body.title].find(nonblank)
  const shown = new Set<string>()
  function line(value: unknown, role?: 'title' | 'subtitle') {
    if (!nonblank(value) || shown.has(value)) return
    shown.add(value)
    out.separate()
    out.text(value, role && {role})
  }
  function field(label: string, value: unknown) {
    if (!nonblank(value)) return
    out.separate()
    out.text(label+'  ', {role:'note'})
    out.text(value)
  }
  line(category, heading && heading !== category ? 'subtitle' : 'title')
  line(heading, 'title')
  const cancelled = event === body.calendar_event && (event.status === 3 || event.status === '3')
  const reply = type === 'general_calendar' && object(body.rsvp_card_info) && event === body.rsvp_card_info.basic_event_info &&
    (body.calendar_type === 4 || body.calendar_type === '4') ? body.rsvp_card_info : undefined
  const invalid = reply?.card_status === 2 || reply?.card_status === '2'
  if (out.rich === 'structured') out.header?.(cancelled || invalid ? 'warning' : 'info')
  if (cancelled) line('Cancelled')
  if (invalid) line('Invitation no longer valid')
  if (reply?.card_status === 1 || reply?.card_status === '1') line('Updated')
  if (reply) responses(reply,field)
  if (task && object(summary)) post(summary)
  if (start || end) {
    if (start && end && end > start) field('Time', rangeText(start, end, event))
    else {
      field(task ? 'Due' : 'Start', start ? rangeText(start, undefined, event) : first)
      field('End', end ? rangeText(end, undefined, event) : last)
    }
  } else {
    line(first)
    line(last)
  }
  field('Location',places(event))
  if (type === 'share_calendar_event' || type === 'general_calendar' || type === 'share_calendar') {
    field('Rooms',rooms(event))
    previousValues(event,field)
  }
  const count = event.attendee_count ?? body.attendees_count ??
    (Array.isArray(event.attendees) ? event.attendees.length : undefined)
  if ((typeof count === 'string' || typeof count === 'number') && /^[1-9]\d{0,8}$/u.test(String(count)))
    field('Attendees', String(count))
  for (const value of [body.title, body.text, body.content, body.description, event.description]) line(value)
  if (event === body.rsvp_comment_info) line(event.comment)
}
