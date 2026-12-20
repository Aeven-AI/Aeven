/**
 * One build of a phone app as its Host tells it, read for as long as it is shown. The build runs on the Host, so it
 * goes on when the reader closes what shows it.
 * @module
 */
import { useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@aeven/client-ui-slots'
import { knownPhoneBuild, phoneBuild, type PhoneBuild } from './app-preview.ts'

/** Wait between two reads while a build runs, and while a phone can download it, which ends after a time, in milliseconds. */
const BUILDING_MS = 1000
const READY_MS = 30_000

/** A shown build. */
export interface ShownBuild {
  /** Null until the Host has answered. */
  readonly build: PhoneBuild | null
  /** Start a build; one already running goes on. */
  readonly start: () => Promise<void>
}

/**
 * Follow one build of an app.
 * @param sessionId - the conversation whose workspace holds the app.
 * @param path - the app's page.
 * @param target - the file it makes: for one's own phone, or for Google Play.
 * @param t - namespace-bound translate.
 * @param fail - told why a build or its start failed, in the reader's words.
 * @param onMade - called once when a build that ran while it was followed made its file.
 * @param onTold - called with each answer of the Host, also one that tells nothing new.
 * @returns the build.
 */
export function usePhoneBuild(
  sessionId: string, path: string, target: 'android' | 'play', t: TranslateNS<'sidebarFiles'>,
  fail: (problem: string) => void, onMade?: () => void, onTold?: (build: PhoneBuild) => void,
): ShownBuild {
  const [build, setBuild] = useState<PhoneBuild | null>(() => knownPhoneBuild(sessionId, path, target))
  const state = build?.state
  const heard = useRef(onTold)
  heard.current = onTold
  // What is shown at first is what the Host said before; it is read once however fresh that is.
  const read = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    const ask = async (): Promise<void> => {
      const told = await phoneBuild(sessionId, path, target, false, controller.signal)
      if (controller.signal.aborted) return
      read.current ||= told !== undefined
      if (told !== undefined) heard.current?.(told)
      // A read that tells nothing new draws nothing.
      if (told !== undefined) setBuild(current => JSON.stringify(current) === JSON.stringify(told) ? current : told)
      // The same state keeps this effect, so it waits again; another state starts it anew.
      if (told === undefined || told.state === state) wait()
    }
    const wait = (): void => {
      const after = !read.current || state === 'building' ? BUILDING_MS : state === 'ready' ? READY_MS : undefined
      if (after !== undefined) timer = window.setTimeout(() => { void ask() }, after)
    }
    if (read.current) wait()
    else void ask()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [sessionId, path, target, state])
  // A build that ended while it was followed says so; one found ended is simply started again.
  const watched = useRef(false)
  const made = useRef(onMade)
  made.current = onMade
  const failed = useRef(fail)
  failed.current = fail
  useEffect(() => {
    if (build?.state === 'building') watched.current = true
    else if (watched.current) {
      watched.current = false
      if (build?.state === 'failed') failed.current(build.detail === '' ? t('publish.failed') : build.detail)
      else if (build?.state === 'made') made.current?.()
    }
  }, [build, t])
  const start = async (): Promise<void> => {
    const told = await phoneBuild(sessionId, path, target, true)
    if (told === undefined) fail(t('publish.failed'))
    else if (told.state === 'no-tools') fail(t('install.noTools'))
    else {
      // A build the Host answers as ended already is told here, so the watch above does not tell it again.
      watched.current = told.state === 'building' || (watched.current && told.state !== 'failed')
      if (told.state === 'failed') fail(told.detail === '' ? t('publish.failed') : told.detail)
      heard.current?.(told)
      setBuild(told)
    }
  }
  return { build, start }
}
