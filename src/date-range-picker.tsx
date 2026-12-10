import { useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { ToolbarButton } from './toolbar-button'

type Range = { from: string; to: string }
const indiaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
const monthName = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const fullDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const asDate = (iso: string) => new Date(iso + 'T00:00:00Z')
const isoDate = (date: Date) => date.toISOString().slice(0, 10)
const monthStart = (iso: string) => iso.slice(0, 8) + '01'
function shiftDay(iso: string, days: number) {
  const date = asDate(iso)
  date.setUTCDate(date.getUTCDate() + days)
  return isoDate(date)
}
function shiftMonth(iso: string, months: number) {
  const date = asDate(monthStart(iso))
  date.setUTCMonth(date.getUTCMonth() + months)
  return isoDate(date)
}
function rangeText({ from, to }: Range) {
  const short = (iso: string) => shortDate.format(asDate(iso))
  if (!from && !to) return 'Any date'
  if (!from) return 'Through ' + short(to)
  if (!to) return 'From ' + short(from)
  if (from === to) return short(from)
  if (from.slice(0, 4) !== to.slice(0, 4)) return short(from) + ', ' + from.slice(0, 4) + ' – ' + short(to) + ', ' + to.slice(0, 4)
  return short(from) + ' – ' + short(to)
}

export function DateRangePicker({ from, to, onChange, submitOnApply = false, allowOpenEnded = false, allowFuture = false, disabled = false }: Range & {
  onChange: (range: Range) => void
  submitOnApply?: boolean
  allowOpenEnded?: boolean
  allowFuture?: boolean
  disabled?: boolean
}) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const today = indiaDate.format(new Date())
  const [draft, setDraft] = useState<Range>({ from, to })
  const [start, setStart] = useState('')
  const [month, setMonth] = useState(monthStart(to || from || today))
  const presets = [
    { name: 'Today', from: today, to: today },
    { name: 'Yesterday', from: shiftDay(today,-1), to: shiftDay(today,-1) },
    { name: 'Last 7 days', from: shiftDay(today,-6), to: today },
    { name: 'Last 30 days', from: shiftDay(today,-29), to: today },
    { name: 'Month to date', from: monthStart(today), to: today },
    ...(allowOpenEnded ? [{ name: 'Any date', from: '', to: '' }] : []),
  ]
  const selected = start ? { from: start, to: start } : draft

  function chooseDate(date: string) {
    if (!start) setStart(date)
    else {
      setDraft(date < start ? { from: date, to: start } : { from: start, to: date })
      setStart('')
    }
  }
  function apply(range: Range, form: HTMLFormElement | null) {
    panel.current?.hidePopover()
    if (submitOnApply && form) {
      // The existing form submit handler reads the selected dates and validates its other fields.
      flushSync(() => onChange(range))
      form.requestSubmit()
    } else onChange(range)
  }

  return <div className="date-range-field">
    <span className="date-range-label">Date range</span>
    <ToolbarButton icon={CalendarDays} variant="accent" className="date-range-trigger" popoverTarget={id} disabled={disabled}
      aria-label={'Date range, ' + rangeText({ from, to })} onClick={() => {
        if (!panel.current?.matches(':popover-open')) {
          setDraft({ from, to })
          setStart('')
          setMonth(monthStart(to || from || today))
        }
      }}>
      {rangeText({ from, to })}
    </ToolbarButton>
    <div popover="auto" id={id} ref={panel} className="date-range-popover" role="dialog" aria-label="Choose date range">
      <div className="date-range-body">
        <div className="date-range-presets" role="group" aria-label="Date presets">
          {presets.map(preset => <button type="button" className="quiet" key={preset.name}
            aria-pressed={selected.from === preset.from && selected.to === preset.to}
            onClick={() => {
              setDraft({ from: preset.from, to: preset.to })
              setStart('')
              setMonth(monthStart(preset.to || today))
            }}>{preset.name}</button>)}
        </div>
        <div className="date-range-calendar" onKeyDown={event => {
          const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
          const offset = offsets[event.key]
          const current = event.target instanceof HTMLButtonElement ? event.target.dataset.calendarDay : undefined
          if (!offset || !current) return
          event.preventDefault()
          const next = shiftDay(current,offset)
          if (!allowFuture && next > today) return
          const getDay = () => panel.current?.querySelector<HTMLButtonElement>('[data-calendar-day="'+next+'"]')
          if (!getDay()?.getClientRects().length) flushSync(() => setMonth(monthStart(next)))
          getDay()?.focus()
        }}>
          <div className="date-range-month-controls">
            <button type="button" className="icon-button" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month,-1))}><ChevronLeft size={18}/></button>
            <button type="button" className="icon-button" aria-label="Next month" disabled={!allowFuture && month >= monthStart(today)}
              onClick={() => setMonth(shiftMonth(month,1))}><ChevronRight size={18}/></button>
          </div>
          <CalendarMonth month={shiftMonth(month,-1)} earlier selected={selected} today={today} allowFuture={allowFuture} chooseDate={chooseDate}/>
          <CalendarMonth month={month} selected={selected} today={today} allowFuture={allowFuture} chooseDate={chooseDate}/>
        </div>
      </div>
      <div className="date-range-footer">
        <span aria-live="polite">{start ? 'Choose an end date' : rangeText(selected)}</span>
        {allowOpenEnded && start && <div className="row-actions">
          <button type="button" className="quiet" onClick={event => apply({ from: start, to: '' },event.currentTarget.form)}>From only</button>
          <button type="button" className="quiet" onClick={event => apply({ from: '', to: start },event.currentTarget.form)}>Through only</button>
        </div>}
        <button type="button" className="primary" onClick={event => apply(selected,event.currentTarget.form)}>Apply</button>
      </div>
    </div>
  </div>
}

function CalendarMonth({ month, earlier, selected, today, allowFuture, chooseDate }: {
  month: string; earlier?: boolean; selected: Range; today: string; allowFuture: boolean; chooseDate: (iso: string) => void
}) {
  const name = monthName.format(asDate(month))
  const leading = asDate(month).getUTCDay()
  const days = Number(shiftDay(shiftMonth(month,1),-1).slice(-2))
  const tabStop = [selected.from, selected.to, today].find(date => date && monthStart(date) === month) ?? month
  return <section className={'date-range-month'+(earlier?' date-range-earlier':'')} aria-label={name}>
    <h3>{name}</h3>
    <div className="date-range-days">
      {weekdayNames.map(day => <span key={day} className="date-range-weekday" aria-hidden="true">{day[0]}</span>)}
      {Array.from({ length: leading },(_,index) => <span key={'pad-'+index} aria-hidden="true"/>)}
      {Array.from({ length: days },(_,index) => {
        const date = shiftDay(month,index)
        const inRange = Boolean(selected.from && selected.to && date >= selected.from && date <= selected.to)
        const edge = date === selected.from || date === selected.to
        return <button type="button" key={date} data-calendar-day={date} tabIndex={date === tabStop ? 0 : -1}
          aria-label={fullDate.format(asDate(date))} aria-pressed={inRange || edge}
          aria-current={date === today ? 'date' : undefined} disabled={!allowFuture && date > today}
          className={edge ? 'date-range-edge' : inRange ? 'date-range-selected' : undefined}
          onClick={() => chooseDate(date)}>{index+1}</button>
      })}
    </div>
  </section>
}
