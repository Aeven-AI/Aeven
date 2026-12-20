// Server function `find-time`: a signed-in client writes when they want to come, and gets free times to choose from.
//
//   const { data } = await db.functions.invoke('find-time', { body: { words: 'Tuesday after 4, a cut with Lisa' } })
//   data.message, data.times
//
// Show the times as buttons; pressing one books it the way the app's booking form does.
import { fittingTimes } from './free-times.ts'
import { forbidden, json, personOf } from './server.ts'

/** The business's own time zone. */
const TIME_ZONE = 'Europe/Amsterdam'

export default async function handler(request: Request): Promise<Response> {
  // The owner pays for each question, so only people who signed in may ask; each question counts for the app's day.
  if (personOf(request) === null) return forbidden()
  const { words } = (await request.json().catch(() => ({}))) as { words?: unknown }
  if (typeof words !== 'string' || words.trim() === '') return json({ error: 'say when you want to come' }, 400)
  return json(await fittingTimes(words, TIME_ZONE))
}
