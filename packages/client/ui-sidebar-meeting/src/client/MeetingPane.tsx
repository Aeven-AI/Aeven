/**
 * The Recorder pane. Idle, it offers one large record control inside soft rings. Recording, it
 * shows the elapsed time, the transcript as phrases arrive, and a control row: add to chat, stop,
 * discard, with a live level meter per source. Done, the transcript stays with actions to add it to
 * the chat, copy it, or start again.
 *
 * A finished recording with speech is saved automatically; the idle view's bottom button opens the
 * saved recordings in a modal.
 *
 * Opening the pane downloads the Host's speech recognition model, while voice input is on, and its
 * speaker diarization models when they are missing, with a progress bar at the top for each until it is
 * ready. Pressing record while the speech model is missing, failed or cancelled starts its download.
 */
import type { ReactNode } from 'react'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AudioPlayer, Button, IconLucideCheck, IconLucideCopy, IconLucideMic, IconLucideX, Spinner, Switch, TextShimmer, Tooltip } from '@aeven/client-ui-primitives'
import type { DiarizationState, SpeechCatalog } from '@aeven/api-speech-to-text/types'
import type { SpeechPreparationState, SpeechProviderId } from '@aeven/speech-to-text/types'
import type { ObservableSnapshot } from '@aeven/client-store'
import type { SidebarContentPaneProps } from '@aeven/client-ui-sidebar-select/client'
import { formatDate, formatDuration, groupTurns, namesSpeakers, speakerLabel, transcriptText, type MeetingTranslate, type TranscriptLine } from './format.ts'
import { List, MessageSquarePlus, StopSquare } from './icons.tsx'
import type { RecordingLibrary } from './library.ts'
import { choosesOtherApps, type MeetingRecorder, type RecorderError, type RecorderSnapshot, type Speaker } from './recorder.ts'
import { RecordingsModal } from './RecordingsModal.tsx'
import css from './MeetingPane.module.css'

export type { MeetingTranslate } from './format.ts'

/** What the plugin hands each Recorder pane besides the column's props. */
export interface MeetingPaneProps extends SidebarContentPaneProps {
  readonly t: MeetingTranslate
  readonly recorder: MeetingRecorder
  /** The account's saved recordings. */
  readonly library: RecordingLibrary
  /** The Host speaker diarizer's state; null until first observed. */
  readonly diarization: ObservableSnapshot<DiarizationState | null>
  /** Start or join the diarizer's model download. */
  readonly prepareDiarization: () => void
  /** The Host speech providers and the voice input selection; null until first observed. */
  readonly speech: ObservableSnapshot<SpeechCatalog | null>
  /** Start or join a speech provider's model preparation. */
  readonly prepareSpeech: (providerId: SpeechProviderId) => void
  /**
   * Append text to a session's composer draft.
   * @returns false when the session has no composer to receive it.
   */
  readonly addToChat: (sessionId: string, text: string) => boolean
  /** Open Settings on the voice input section. */
  readonly openVoiceSettings: () => void
}

/** Scroll-edge slack below which a pixel of overflow is not worth a fade. */
const EDGE_TOLERANCE = 1

/**
 * The live recording's phrases, timed from its start.
 * @param state - the recording.
 * @returns its transcript lines.
 */
function linesOf(state: RecorderSnapshot): TranscriptLine[] {
  const origin = state.startedAt ?? 0
  return state.segments.map(segment => ({
    speaker: segment.speaker, voice: segment.voice, offsetMs: segment.startedAt - origin, text: segment.text,
  }))
}

/**
 * Render the Recorder for one pill.
 * @param props - column props, dictionary, the shared recorder, and the diarizer state.
 * @returns the pane.
 */
export function MeetingPane(props: MeetingPaneProps): ReactNode {
  const { t, recorder, library, sessionId, visible, addToChat, openVoiceSettings } = props
  const { diarization, prepareDiarization, speech, prepareSpeech } = props
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [otherApps, setOtherApps] = useState(false)
  const state = useSyncExternalStore(recorder.subscribe, recorder.getSnapshot)
  const diarizer = useSyncExternalStore(listener => diarization.subscribe(listener), () => diarization.getSnapshot())
  const catalog = useSyncExternalStore(listener => speech.subscribe(listener), () => speech.getSnapshot())
  // The selected provider while voice input is on; turned off, nothing is downloaded and recording says so.
  const voice = catalog?.selection.enabled === true
    ? catalog.providers.find(provider => provider.id === catalog.selection.providerId)
    : undefined
  const preparation = voice?.preparation
  const recording = state.phase === 'recording'
  const now = useTicker(recording)
  const elapsed = state.startedAt === null ? 0 : (state.stoppedAt ?? now) - state.startedAt
  const time = formatDuration(elapsed)


  // Opening the Recorder fetches the speaker models it will need.
  useEffect(() => {
    if (visible && diarizer?.phase === 'unprepared') prepareDiarization()
  }, [visible, diarizer?.phase, prepareDiarization])
  const voiceId = voice?.id
  useEffect(() => {
    if (visible && voiceId !== undefined && preparation?.phase === 'unprepared') prepareSpeech(voiceId)
  }, [visible, voiceId, preparation?.phase, prepareSpeech])
  const prepareVoice = (): void => { if (voiceId !== undefined) prepareSpeech(voiceId) }
  const start = (): void => {
    // Record is where a meeting is asked for, so it starts a missing, failed or cancelled model itself, and wakes a
    // worker stopped while idle so it is ready for the first phrase.
    if (preparation?.phase === 'unprepared' || preparation?.phase === 'failed' || preparation?.phase === 'cancelled'
      || preparation?.phase === 'standby') prepareVoice()
    void recorder.start(!choosesOtherApps() || otherApps)
  }

  const rootRef = useRef<HTMLDivElement>(null)
  useLevels(rootRef, recorder, recording && visible)
  const idle = state.phase === 'idle' || state.phase === 'starting'
  const transcript = (): string => transcriptText(t, state.startedAt ?? Date.now(), elapsed, linesOf(state))

  return (
    <div ref={rootRef} className={css.root} data-meeting-phase={state.phase}>
      <SpeechProgress t={t} state={preparation} onRetry={prepareVoice} />
      <DiarizerProgress t={t} state={diarizer} onRetry={prepareDiarization} />
      {idle
        ? (
          <>
            <Idle t={t} state={state} onStart={start} openVoiceSettings={openVoiceSettings}
              otherApps={choosesOtherApps() ? otherApps : undefined} onOtherApps={setOtherApps} />
            <footer className={css.actions}>
              <Tooltip label={t('recordings.open')} side="top">
                <button type="button" className={css.iconButton} aria-label={t('recordings.open')} onClick={() => { setLibraryOpen(true) }}>
                  <List />
                </button>
              </Tooltip>
            </footer>
          </>
        )
        : (
          <>
            <header className={css.header}>
              <div className={css.headerRow}>
                <span className={css.status} data-live={recording || undefined}>
                  {t(recording ? 'status.recording' : state.phase === 'finishing' ? 'status.finishing' : 'status.done')}
                  {state.phase !== 'done' && <span className={css.statusDot} aria-hidden />}
                </span>
                <span className={css.headerEnd}>
                  {state.saved !== null && <span className={css.saved} data-saved={state.saved}>{t(`saved.${state.saved}`)}</span>}
                  <span className={css.timer}>{time}</span>
                </span>
              </div>
              {recording && (
                <div className={css.meters}>
                  <Meter label={t('speaker.me')} speaker="me" />
                  {state.system === 'on' && <Meter label={t('speaker.them')} speaker="them" />}
                </div>
              )}
              {state.system !== null && state.system !== 'on' && (
                <p className={css.notice}>{t(choosesOtherApps() ? 'source.otherAppsMissing' : state.system === 'denied' ? 'source.systemDenied' : 'source.systemUnavailable')}</p>
              )}
              {state.phase === 'done' && state.audio !== null && <FinishedAudio t={t} audio={state.audio} startedAt={state.startedAt ?? Date.now()} />}
            </header>

            <Transcript t={t} state={state} />

            {state.error !== null && <p className={css.error} role="alert">{errorText(t, state.error)}</p>}

            {recording
              ? (
                <footer className={css.controls}>
                  <Tooltip label={t('addToChat')} side="top">
                    <button type="button" className={css.side} aria-label={t('addToChat')}
                      disabled={state.segments.length === 0} onClick={() => { addToChat(sessionId, transcript()) }}>
                      <MessageSquarePlus />
                    </button>
                  </Tooltip>
                  <Tooltip label={t('stop')} side="top">
                    <button type="button" className={css.stop} aria-label={t('stop')} onClick={() => { recorder.stop() }}>
                      <StopSquare />
                    </button>
                  </Tooltip>
                  <Tooltip label={t('discard')} side="top">
                    <button type="button" className={css.side} aria-label={t('discard')} onClick={() => { recorder.discard() }}>
                      <IconLucideX />
                    </button>
                  </Tooltip>
                </footer>
              )
              : <DoneActions t={t} state={state} transcript={transcript} onAdd={(text) => { addToChat(sessionId, text) }}
                onNew={() => { recorder.discard() }} onLibrary={() => { setLibraryOpen(true) }} />}
          </>
        )}
      <RecordingsModal t={t} library={library} open={libraryOpen} onClose={() => { setLibraryOpen(false) }}
        addToChat={(text) => { addToChat(sessionId, text) }} onRemoved={(id) => { recorder.forget(id) }} />
    </div>
  )
}

/**
 * One model's readiness at the top of the pane: a progress bar while it downloads, a status line while it
 * loads, a retry after a failure, and nothing otherwise.
 */
function ModelProgress({ t, label, download, loading, failure, onRetry }: {
  t: MeetingTranslate
  /** The download line's text. */
  label: string
  /** Bytes so far and, when known, in total, while the download runs. */
  download: { readonly completedBytes: number; readonly totalBytes?: number } | undefined
  /** The status line while the model loads after its download. */
  loading?: string | undefined
  /** Why preparation failed. */
  failure: string | undefined
  onRetry: () => void
}): ReactNode {
  if (download !== undefined) {
    const { completedBytes, totalBytes } = download
    const fraction = totalBytes === undefined || totalBytes === 0 ? 0 : completedBytes / totalBytes
    const mb = (bytes: number): string => (bytes / 1_000_000).toFixed(1)
    return (
      <div className={css.download} role="status">
        <div className={css.downloadRow}>
          <span>{label}</span>
          <span className={css.downloadBytes}>
            {totalBytes === undefined
              ? t('download.done', { done: mb(completedBytes) })
              : t('download.progress', { done: mb(completedBytes), total: mb(totalBytes) })}
          </span>
        </div>
        <div className={css.downloadTrack} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
          <span className={css.downloadFill} style={{ transform: `scaleX(${String(fraction)})` }} />
        </div>
      </div>
    )
  }
  if (loading !== undefined) {
    return (
      <div className={css.download} role="status">
        <div className={css.downloadRow}><span>{loading}</span></div>
      </div>
    )
  }
  if (failure !== undefined) {
    return (
      <div className={css.download} role="alert">
        <p className={css.downloadError}>{failure}</p>
        <Button variant="outline" size="sm" className={css.button} onClick={onRetry}>{t('download.retry')}</Button>
      </div>
    )
  }
  return null
}

/** The speech recognition model's preparation; absent while voice input is off. */
function SpeechProgress({ t, state, onRetry }: {
  t: MeetingTranslate
  state: SpeechPreparationState | undefined
  onRetry: () => void
}): ReactNode {
  return (
    <ModelProgress t={t} label={t('speech.downloading')} onRetry={onRetry}
      download={state?.phase === 'downloading' ? state : undefined}
      loading={state?.phase === 'loading' ? t('speech.loading') : undefined}
      failure={state?.phase === 'failed' ? t('speech.failed', { message: state.message }) : undefined} />
  )
}

/** The diarizer model download. */
function DiarizerProgress({ t, state, onRetry }: {
  t: MeetingTranslate
  state: DiarizationState | null
  onRetry: () => void
}): ReactNode {
  return (
    <ModelProgress t={t} label={t('diarization.downloading')} onRetry={onRetry}
      download={state?.phase === 'downloading' ? state : undefined}
      failure={state?.phase === 'failed' ? t('diarization.failed', { message: state.message }) : undefined} />
  )
}

/** The idle hero: record control, sources, and a start failure with its remedy. */
function Idle({ t, state, onStart, openVoiceSettings, otherApps, onOtherApps }: {
  t: MeetingTranslate
  state: RecorderSnapshot
  onStart: () => void
  openVoiceSettings: () => void
  /** Whether other apps' sound is recorded too; absent where that is no choice. */
  otherApps: boolean | undefined
  onOtherApps: (on: boolean) => void
}): ReactNode {
  const starting = state.phase === 'starting'
  const settingsRemedy = state.error?.kind === 'voiceOff' || state.error?.kind === 'voiceNotReady'
  return (
    <div className={css.hero}>
      <div className={css.stage}>
        <span className={css.ring} data-ring="outer" aria-hidden />
        <span className={css.ring} data-ring="middle" aria-hidden />
        <span className={css.ring} data-ring="inner" aria-hidden />
        <button type="button" className={css.record} aria-label={t('start')} aria-busy={starting || undefined} onClick={() => { if (!starting) onStart() }}>
          {starting ? <Spinner /> : <IconLucideMic />}
        </button>
      </div>
      <h2 className={css.title}>{t(starting ? 'status.starting' : 'start')}</h2>
      <p className={css.intro}>{t('intro')}</p>
      {otherApps !== undefined && (
        <div className={css.source}>
          <span>{t('source.otherApps')}</span>
          <Switch checked={otherApps} disabled={starting} onChange={onOtherApps} label={t('source.otherApps')} />
        </div>
      )}
      {state.error !== null && (
        <div className={css.startError} role="alert">
          <p>{errorText(t, state.error)}</p>
          {settingsRemedy && <Button variant="outline" size="sm" className={css.button} onClick={openVoiceSettings}>{t('openSettings')}</Button>}
        </div>
      )}
    </div>
  )
}

/**
 * The transcript list, following new phrases while the reader is at its end. It scrolls without a
 * scrollbar; its top and bottom edges fade while more of the transcript lies beyond them.
 */
function Transcript({ t, state }: { t: MeetingTranslate; state: RecorderSnapshot }): ReactNode {
  const listRef = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [fade, setFade] = useState({ top: false, bottom: false })
  const lines = linesOf(state)
  const turns = groupTurns(lines)
  // With the computer's audio on, another voice can arrive at any moment, so the names show from the start.
  const named = state.system === 'on' || namesSpeakers(lines)

  const measure = (): void => {
    const list = listRef.current
    if (list === null) return
    const top = list.scrollTop > EDGE_TOLERANCE
    const bottom = list.scrollTop + list.clientHeight < list.scrollHeight - EDGE_TOLERANCE
    setFade(current => current.top === top && current.bottom === bottom ? current : { top, bottom })
  }

  useLayoutEffect(() => {
    const list = listRef.current
    if (list !== null && pinned.current) list.scrollTop = list.scrollHeight
    measure()
  }, [state.segments, state.pending])

  useEffect(() => {
    const list = listRef.current
    if (list === null) return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => { observer.disconnect() }
  }, [])

  return (
    <div ref={listRef} className={css.transcript} data-fade-top={fade.top || undefined} data-fade-bottom={fade.bottom || undefined}
      onScroll={(event) => {
        const list = event.currentTarget
        pinned.current = list.scrollTop + list.clientHeight >= list.scrollHeight - 24
        measure()
      }}>
      {turns.map(turn => (
        <article key={turn.key} className={css.turn} data-speaker={turn.speaker} data-voice={turn.voice}>
          <div className={css.turnHead}>
            {named && <span className={css.speaker}>{speakerLabel(t, turn.speaker, turn.voice)}</span>}
            <span className={css.offset}>{formatDuration(turn.offsetMs)}</span>
          </div>
          <p className={css.turnText}>{turn.text}</p>
        </article>
      ))}
      {state.pending > 0 && <TextShimmer active className={css.pending}>{t('transcribing')}</TextShimmer>}
      {turns.length === 0 && state.pending === 0 && (
        <p className={css.placeholder}>{t(state.phase === 'recording' ? 'listening' : state.phase === 'done' ? 'empty' : 'transcribing')}</p>
      )}
    </div>
  )
}

/**
 * The finished recording's audio under the Recordings window's player, from the track this device just recorded.
 */
function FinishedAudio({ t, audio, startedAt }: { t: MeetingTranslate; audio: Blob; startedAt: number }): ReactNode {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    const created = URL.createObjectURL(audio)
    setUrl(created)
    return () => { URL.revokeObjectURL(created) }
  }, [audio])
  const labels = { play: t('audio.play'), pause: t('audio.pause'), mute: t('audio.mute'), unmute: t('audio.unmute'), seek: t('audio.seek') }
  return (
    <div className={css.player}>
      <AudioPlayer src={url} label={formatDate(startedAt)} labels={labels} />
    </div>
  )
}

/**
 * Actions under a finished (or finishing) transcript, as round icon buttons: copy, a new recording, the saved
 * recordings, and add to chat.
 */
function DoneActions({ t, state, transcript, onAdd, onNew, onLibrary }: {
  t: MeetingTranslate
  state: RecorderSnapshot
  transcript: () => string
  onAdd: (text: string) => void
  onNew: () => void
  onLibrary: () => void
}): ReactNode {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => { setCopied(false) }, 1500)
    return () => { clearTimeout(timer) }
  }, [copied])
  const hasText = state.segments.length > 0
  return (
    <footer className={css.actions}>
      <Tooltip label={t(copied ? 'copied' : 'copy')} side="top">
        <button type="button" className={css.iconButton} aria-label={t(copied ? 'copied' : 'copy')} disabled={!hasText}
          onClick={() => { void navigator.clipboard.writeText(transcript()).then(() => { setCopied(true) }, () => undefined) }}>
          {copied ? <IconLucideCheck /> : <IconLucideCopy />}
        </button>
      </Tooltip>
      <Tooltip label={t('newRecording')} side="top">
        <button type="button" className={css.iconButton} aria-label={t('newRecording')} onClick={onNew}>
          <IconLucideMic />
        </button>
      </Tooltip>
      <Tooltip label={t('recordings.open')} side="top">
        <button type="button" className={css.iconButton} aria-label={t('recordings.open')} onClick={onLibrary}>
          <List />
        </button>
      </Tooltip>
      <Tooltip label={t('addToChat')} side="top">
        <button type="button" className={css.iconButton} aria-label={t('addToChat')} disabled={!hasText} onClick={() => { onAdd(transcript()) }}>
          <MessageSquarePlus />
        </button>
      </Tooltip>
    </footer>
  )
}

/** One source's level bar; its fill reads the `--level-<speaker>` variable set by `useLevels`. */
function Meter({ label, speaker }: { label: string; speaker: Speaker }): ReactNode {
  return (
    <div className={css.meter} data-speaker={speaker}>
      <span className={css.meterLabel}>{label}</span>
      <span className={css.meterTrack}><span className={css.meterFill} /></span>
    </div>
  )
}

/**
 * Drive the level meters and the stop control's halo from the live analysers by writing
 * CSS variables, so levels never re-render React.
 * @param rootRef - the pane root receiving `--level-me`, `--level-them`, `--level`.
 * @param recorder - the recorder whose analysers are read.
 * @param running - whether to sample (recording and on screen).
 */
function useLevels(rootRef: { readonly current: HTMLDivElement | null }, recorder: MeetingRecorder, running: boolean): void {
  useEffect(() => {
    if (!running) return undefined
    const buffer = new Float32Array(512)
    let frame = 0
    const levelOf = (speaker: Speaker): number => {
      const analyser = recorder.analyser(speaker)
      if (analyser === undefined) return 0
      const samples = buffer.subarray(0, analyser.fftSize)
      analyser.getFloatTimeDomainData(samples)
      let sum = 0
      for (const sample of samples) sum += sample * sample
      // RMS of speech sits around 0.02–0.2; the square root spreads it over the bar.
      return Math.min(1, Math.sqrt(Math.sqrt(sum / samples.length) * 6))
    }
    const tick = (): void => {
      const root = rootRef.current
      if (root !== null) {
        const me = levelOf('me'), them = levelOf('them')
        root.style.setProperty('--level-me', me.toFixed(3))
        root.style.setProperty('--level-them', them.toFixed(3))
        root.style.setProperty('--level', Math.max(me, them).toFixed(3))
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(frame) }
  }, [recorder, rootRef, running])
}

/**
 * The current time, refreshed every second while `running`.
 * @param running - whether to tick.
 * @returns epoch milliseconds.
 */
function useTicker(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return undefined
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [running])
  return now
}

/**
 * Localize a recorder failure.
 * @param t - the Recorder dictionary.
 * @param error - the failure.
 * @returns the message.
 */
function errorText(t: MeetingTranslate, error: RecorderError): string {
  switch (error.kind) {
    case 'permission': return t('error.permission')
    case 'unavailable': return t('error.unavailable')
    case 'voiceOff': return t('error.voiceOff')
    case 'voiceNotReady': return t('error.voiceNotReady')
    case 'failed': return t('error.failed', { message: error.message })
    case 'transcription': return t('error.transcription', { message: error.message })
  }
}
