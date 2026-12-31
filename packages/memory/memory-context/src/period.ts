/**
 * The past time a message names, such as yesterday or last week, as a window of instants in the person's zone. Recall
 * lists what memory recorded in it, because no word of such a message matches those memories.
 * @module @aeven/memory-context/period
 */
import { localDay } from './profile.ts'

/** A window of instants and how the recalled block names it. */
export interface NamedPeriod {
  /** First instant of the window, epoch milliseconds. */
  readonly fromMs: number
  /** End of the window, exclusive, never later than the turn. */
  readonly toMs: number
  /** The window in words, for the model. */
  readonly label: string
}

/** A letter before or after a match means the words are part of a longer one. */
const word = (words: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, 'iu')

const TWO_DAYS_AGO = word('the day before yesterday|day before yesterday|eergisteren|anteayer|antes de ayer')
const LAST_NIGHT = word('last night|yesterday evening|yesterday night|gisteravond|gisternacht|anoche|ayer por la noche')
const DAYS_AGO = word('(\\d{1,2}) days ago|(\\d{1,2}) dagen geleden|hace (\\d{1,2}) d[ií]as')
const YESTERDAY = word('yesterday|gisteren|ayer')
const LAST_WEEK = word('last week|vorige week|afgelopen week|la semana pasada|semana pasada')

/** Hour at which the evening that {@link LAST_NIGHT} names begins. */
const EVENING_HOUR = 18
/** Longest span {@link DAYS_AGO} reaches back, in days. */
const MAX_DAYS_AGO = 31

/**
 * The instant at which a zone's clock shows a calendar day and hour. Days outside the month roll over, so
 * `day - 1` on the first is the last day of the month before.
 */
function zonedInstant(year: number, month: number, day: number, hour: number, timeZone: string | undefined): number {
  const wall = Date.UTC(year, month - 1, day, hour)
  const offsetAt = (instant: number): number => {
    const parts = new Intl.DateTimeFormat('en-US', {
      ...timeZone === undefined ? {} : { timeZone },
      hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
    }).formatToParts(new Date(instant))
    const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find(entry => entry.type === type)?.value ?? 0)
    return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute')) - instant
  }
  // The second pass corrects a first guess that fell on the other side of a clock change.
  return wall - offsetAt(wall - offsetAt(wall))
}

/** A calendar day in words, as the zone shows it. */
function dayName(instant: number, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat('en-GB', {
    ...timeZone === undefined ? {} : { timeZone }, weekday: 'long', day: 'numeric', month: 'long',
  }).format(new Date(instant)).replace(',', '')
}

/**
 * Read the past time a message names. English, Dutch and Spanish wordings of yesterday, last night, the day before
 * yesterday, a number of days ago and last week are known; the first of them in that order of precedence decides. A
 * named day runs on until `dayEndHour` of the next morning, because what a person calls yesterday evening is often
 * recorded after midnight.
 * @param text - the person's message.
 * @param now - epoch milliseconds of the turn.
 * @param timeZone - the person's IANA zone, or undefined for the host's own.
 * @param dayEndHour - hour of the next morning up to which a named day runs.
 * @returns the window, or undefined when the message names no such time.
 */
export function namedPeriod(text: string, now: number, timeZone: string | undefined, dayEndHour: number): NamedPeriod | undefined {
  const today = localDay(now, timeZone)
  const at = (dayOffset: number, hour: number): number => zonedInstant(today.year, today.month, today.day + dayOffset, hour, timeZone)
  const day = (back: number): NamedPeriod => {
    const fromMs = at(-back, 0)
    return { fromMs, toMs: Math.min(now, at(1 - back, dayEndHour)), label: dayName(fromMs, timeZone) }
  }
  if (TWO_DAYS_AGO.test(text)) return day(2)
  if (LAST_NIGHT.test(text)) {
    const fromMs = at(-1, EVENING_HOUR)
    return { fromMs, toMs: Math.min(now, at(0, dayEndHour)), label: `the evening and night of ${dayName(fromMs, timeZone)}` }
  }
  const ago = DAYS_AGO.exec(text)
  const back = Number(ago?.[1] ?? ago?.[2] ?? ago?.[3] ?? 0)
  if (back >= 1 && back <= MAX_DAYS_AGO) return day(back)
  if (YESTERDAY.test(text)) return day(1)
  if (LAST_WEEK.test(text)) {
    // Weeks start on Monday.
    const sinceMonday = (new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay() + 6) % 7
    const fromMs = at(-sinceMonday - 7, 0)
    const toMs = at(-sinceMonday, 0)
    return { fromMs, toMs, label: `${dayName(fromMs, timeZone)} to ${dayName(at(-sinceMonday - 1, 12), timeZone)}` }
  }
  return undefined
}
