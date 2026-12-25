/** The default composer body: the 'conversation.composer.bar' slot entry.
 * Machine state arrives through the standard provide channel
 * (useInput + inputActions); the keyboard/DOM command face and stop arrive
 * through this entry's own inject, whose hooks compartment binds
 * useNotices/useLexicon; layout-phase inputs (variant and placeholder) ride
 * the owner props. Session facts
 * (running/removed/promptError) are self-selected via useSession.
 *
 * The text surface is the shell-owned Lexical editor bound here through
 * ComposerContentEditable; chips render as decorator portals, and the
 * keymap registers submit/menu/paste gestures on the editor command layer.
 * The no-session state renders the SAME div inert as the Workspace-picker
 * trigger instead of a parallel tree.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react'
import clsx from 'clsx'
import {
  IconArrowUpOutline20, IconGoalOutline16, IconListPenOutline16, IconLucideBees, IconLucideCamera, IconLucideChefHat,
  Button, IconPaperclipOutline16, IconPlusOutline20, IconStopFill20, Menu, Modal, RiskConfirmation, Tooltip, holdScreenAwake,
  lastPressWasTouch,
} from '@aeven/client-ui-primitives'
import type { MenuEntry } from '@aeven/client-ui-primitives'
// Type-only: the `plan` projection key merge (the TodoDock posture — the
// composer reads a host-computed value; the domain owns the key).
import type {} from '@aeven/plan-mode/client'
// Type-only: the `goal` projection key merge (hint disambiguation).
import type {} from '@aeven/goal/client'
// Type-only: the `nextPrompt` projection key merge (the suggested next message).
import type {} from '@aeven/session-next-prompt/client'
// The `imageLimits` projection key merge (intake pre-check) arrives with the
// wire types: apiproxy's sessions contract declares it, and client-runtime's
// api-remotes import already places it in every client program.
import type { Translate } from '@aeven/client-ui-slots'
import type { ComposerBarProps } from '../contract/slots.ts'
import { ComposerContentEditable } from './editor/ComposerContentEditable.tsx'
import { DecoratorPortals } from './editor/DecoratorPortals.tsx'
import { registerComposerKeymap } from './editor/keymap.ts'
import { attachmentErrorText, desktopAwayTitle, imageSizeText } from '../image-labels.ts'
import { ComposerOptions } from './ComposerOptions.tsx'
import { CameraDialog } from './camera/CameraDialog.tsx'
import css from './InputBar.module.css'

/**
 * Where a keyboard-shortcut placeholder is worth showing: a mouse-and-keyboard device with room for it on one line.
 * A touch screen has no Cmd/Ctrl+Enter, and a narrow composer wraps the hint onto a second line.
 */
const SHORTCUT_HINT_QUERY = '(hover: hover) and (pointer: fine) and (min-width: 640px)'

/**
 * Follow {@link SHORTCUT_HINT_QUERY}. A runtime without `matchMedia` (jsdom) shows the hint.
 * @returns whether the shortcut placeholder fits this device.
 */
function useShortcutHintFits(): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window.matchMedia !== 'function') return () => {}
      const query = window.matchMedia(SHORTCUT_HINT_QUERY)
      query.addEventListener('change', notify)
      return () => { query.removeEventListener('change', notify) }
    },
    () => typeof window.matchMedia !== 'function' || window.matchMedia(SHORTCUT_HINT_QUERY).matches,
  )
}

/** Active inline `@` mention autocomplete for a multi-user chat. */
interface MentionGhost {
  readonly suffix: string
  readonly replacement: string
  readonly start: number
  readonly end: number
}

/**
 * Match a trailing `@<query>` token in a multi-user chat against participant names (Æven first).
 * @param draft - current composer draft text.
 * @param names - participant names offered in this chat.
 * @returns the light-grey ghost suffix and replacement span, or null when nothing matches.
 */
function matchMentionGhost(draft: string, names: readonly string[]): MentionGhost | null {
  if (names.length === 0) return null
  const match = /(?:^|\s)@([^\s]*)$/u.exec(draft)
  if (match === null) return null
  const query = match[1] ?? ''
  const typed = query.toLocaleLowerCase()
  const found = names.find((name) => {
    if (name === 'Æven') return 'aeven'.startsWith(typed) || 'æven'.startsWith(typed)
    return name.toLocaleLowerCase().startsWith(typed)
  })
  if (found === undefined || query.length >= found.length) return null
  return {
    suffix: found.slice(query.length),
    replacement: `@${found} `,
    start: draft.length - query.length - 1,
    end: draft.length,
  }
}

/**
 * Give the focus back after a send on a touch screen, where the on-screen keyboard covers the reply the send starts.
 * A device with a fine pointer keeps the focus, so the next message can be typed at once.
 * @returns whether the focus was given back.
 */
function leaveFieldOnTouch(): boolean {
  if (typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: coarse)').matches) return false
  const { activeElement } = document
  if (!(activeElement instanceof HTMLElement)) return false
  activeElement.blur()
  return true
}

export type InputBarProps = ComposerBarProps

export const InputBar = memo(function InputBar({
  useSession, useInput, inputActions, keyboard, addImages, addFiles, removeImage, draftImages, subscribeDrafts,
  resolveSubmitMode, invokeCommand, stop, command, handleRefusal, mentionNames, t,
  renderSlot, useNotices, useLexicon, useMenuLauncher, useNextPromptEnabled,
  useProjection, sessionId, variant, disabled: inert = false, blocked,
  workspacePickerOpen = false, onRequestWorkspace,
  placeholder, accessory,
}: InputBarProps) {
  const input = useInput(s => s)
  const notice = useNotices(s => s)
  void useLexicon // hook seat stays bound by the inject compartment; text-ref decoration rides the shell's editor transforms
  const commandMenuOpen = useMenuLauncher(source => source === 'command')
  const promptError = useSession(s => s.promptError) ?? null
  const running = useSession(s => s.running) ?? false
  // A phone that locks mid-reply suspends the page; keep its screen on while this conversation's turn runs.
  useEffect(() => running ? holdScreenAwake() : undefined, [running])
  const subagent = useSession(s => s.subagent) ?? null
  const removed = useSession(s => s.removed) ?? false
  // Plan mode swaps the composer placeholder (the projection is the folded
  // host value; owner-prop placeholders — hero, session-unavailable — win).
  const planActive = useProjection('plan', plan => plan !== undefined && (plan.pending ? !plan.active : plan.active))
  // Absent (undefined: no frame yet) and cleared (null) both mean no goal.
  const hasGoal = useProjection('goal', goal => goal != null)
  // Session-maybe: the machine faces are absent together while no session is
  // current; the bar renders the same DOM inert instead of a parallel tree.
  const live = input !== undefined && keyboard !== undefined && inputActions !== undefined
  const draft = input?.draft ?? ''
  const editor = keyboard?.editor ?? null
  // Upload progress mutates draft files outside the input machine; the tick
  // re-reads the registry on each change.
  const [draftTick, setDraftTick] = useState(0)
  useEffect(() => subscribeDrafts?.(() => { setDraftTick(tick => tick + 1) }), [subscribeDrafts])
  const attachments = useMemo(
    () => input === undefined || draftImages === undefined ? [] : draftImages(input.imageIds),
    [draftImages, input?.imageIds, draftTick],
  )
  const filesUploading = attachments.some(attachment => attachment.kind === 'file' && attachment.status === 'uploading')
  const filesFailed = attachments.some(attachment => attachment.kind === 'file' && attachment.status === 'error')
  const empty = draft.trim() === '' && attachments.length === 0
  // A composer activity (dictation) claims the whole control row while it records or transcribes.
  const [activity, setActivity] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [cameraOpen, setCameraOpen] = useState(false)
  // Megacook switches the conversation to full access, so the menu entry asks first, like the Full access option.
  const [megacookConfirm, setMegacookConfirm] = useState(false)
  const [megacookAcknowledged, setMegacookAcknowledged] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const addSelection = useRef<ReturnType<NonNullable<typeof keyboard>['caretSpan']> | null>(null)
  // Composer failures (machine error notices, intake rejections, command and
  // prompt failures) open one dialog until dismissed; a newer failure replaces
  // the one showing.
  const [failure, setFailure] = useState<{ title: string; text: string; detail?: string } | null>(null)
  const showFailure = useCallback((title: string, text: string, detail?: string) => {
    setFailure(detail === undefined ? { title, text } : { title, text, detail })
  }, [])
  const dismissFailure = useCallback(() => { setFailure(null) }, [])
  const sendBlocked = useCallback((text: string) => { showFailure(t('error.sendTitle'), text) }, [showFailure, t])
  // A command this session does not serve, or one that fails, opens the failure dialog.
  const reportCommand = (run: Promise<boolean>): void => {
    void run.then((handled) => {
      if (!handled) showFailure(t('error.actionTitle'), t('add.unavailable'))
    }).catch((error: unknown) => {
      showFailure(t('error.actionTitle'), error instanceof Error ? error.message : String(error))
    })
  }
  // The deployment's image-intake limits (absent while no attachment service
  // is composed — the pre-check below then defers entirely to the host).
  const imageLimits = useProjection('imageLimits')
  // File-intake limits and the formats a ready Host reader accepts (absent
  // while the Host composes no document extraction).
  const fileIntake = useProjection('fileIntake')
  // Prompt failures are ordinary failures (no create/attach transaction exists
  // anymore): the dialog announces promptError, the draft stays in the machine,
  // and the user resubmits. A remount over a session whose machine still holds
  // an unresolved promptError deliberately re-announces it once — the failure
  // is still pending, and the dialog is its only surface. Attachment rejections
  // and the subagent delivery refusals show product copy; any other code shows
  // a generic line with the raw message beneath it.
  useEffect(() => {
    if (promptError === null) return
    const { error } = promptError
    if (handleRefusal?.(error.code) === true) return
    switch (error.code) {
      case 'session/attachment-invalid':
      case 'subagent/attachment-invalid':
        showFailure(t('error.attachTitle'), attachmentErrorText(t, error.details.reason, imageLimits))
        return
      case 'session/input-not-applied': {
        const { reason, text, desktop } = error.details
        if (reason === 'edit') showFailure(t('error.editNotAppliedTitle'), t('error.editNotAppliedBody'), text)
        else if (reason === 'command') showFailure(t('error.commandInterruptedTitle'), t('error.commandInterruptedBody'), text)
        else if (reason === 'desktop-away') showFailure(desktopAwayTitle(t, desktop), t('error.desktopAwayTurnBody'))
        else showFailure(t('error.sendTitle'), t('error.notSentBody'), text)
        return
      }
      case 'session/desktop-away':
        showFailure(desktopAwayTitle(t, error.details.desktop), t('error.desktopAwaySendBody'))
        return
      case 'subagent/parent-unavailable':
        showFailure(t('error.sendTitle'), t('error.parentUnavailableBody'))
        return
      case 'subagent/not-resumable':
        showFailure(t('error.sendTitle'), t('error.notResumableBody'))
        return
      // Remote error codes are an open set; every other refusal keeps its own message.
      default:
        showFailure(t('error.sendTitle'), t('error.sendBody'), error.message)
    }
  }, [promptError, showFailure, t, imageLimits, handleRefusal])
  useEffect(() => {
    if (notice?.level === 'error') showFailure(t('error.actionTitle'), notice.text)
  }, [notice, showFailure, t])
  const cardRef = useRef<HTMLDivElement | null>(null)
  /* The composer's overlay seat: the popup a row opens renders here, and the
     Options popup reads it so that using that popup does not dismiss it. */
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  // The Access seat's data: the host-computed permissions projection
  // (undefined = capability absent → the chip renders nothing).
  const permissions = useProjection('permissions')

  // A continuable child without its live parent cannot accept human input,
  // but its independent Stop below stays available while it runs.
  const continuable = subagent?.address.mode === 'continuable'
  const parentOffline = continuable && subagent.parentAvailable !== true
  // Running input stays free; locked = session removed, the
  // inert no-workspace state, the machine faces absent (no session), or a
  // parent-offline continuable child. An owner block also disables input;
  // adjudicating and submitting render read-only so the draft stays visible.
  const disabled = removed || inert || !live || blocked !== undefined || parentOffline
  const locked = disabled
  // The model seat is the ONE control a block leaves live: every block this
  // contract has is cleared by choosing a model, so locking it too would leave
  // the composer asking for the only thing it prevents. The other reasons to
  // be disabled do lock it — there is no session to choose a model for.
  const modelSeatLocked = removed || inert || !live
  const machineBusy = input?.phase === 'adjudicating' || input?.phase === 'submitting'
  // The no-workspace surface remains the resident DOM node but acts as the
  // existing picker trigger. Message controls stay locked until a Session
  // exists; the trigger itself is read-only rather than disabled so pointer
  // and keyboard users can reach the recovery action.
  const workspaceTrigger = inert && !removed && onRequestWorkspace !== undefined
  const editorDisabled = removed || (locked && !workspaceTrigger)
  // A claimed composer activity (dictation) keeps the draft read-only until it releases the row.
  const editable = live && !locked && !machineBusy && !activity
  const canSteerQueue = !locked && !machineBusy && !commandMenuOpen && empty && running && subagent === null
    && input.queue.some(row => row.placement === 'queued')

  useEffect(() => {
    if (input === undefined || inputActions === undefined) return
    if (attachments.length !== input.imageIds.length) {
      inputActions.pruneImages(attachments.map(attachment => attachment.id))
    }
  }, [attachments, input?.imageIds, inputActions])

  // Scroll the draft scrollport the minimum that brings the selection focus
  // into view — the browser's own behavior for typing, performed for the
  // paths where it does not act (programmatic focus with preventScroll, and
  // session switches that land the caret off screen). The live DOM selection
  // is the ruler; no mirror layer exists to consult.
  const revealSelection = (): void => {
    const scrollEl = scrollRef.current
    if (scrollEl === null || scrollEl.scrollHeight <= scrollEl.clientHeight) return
    const selection = window.getSelection()
    if (selection === null || selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    let rect = range.getBoundingClientRect()
    if (rect.height === 0 && rect.width === 0) {
      // A collapsed caret at an empty line reports a zero rect in some
      // engines; the anchor's element box is the line the caret sits on.
      const anchor = selection.anchorNode
      const el = anchor instanceof HTMLElement ? anchor : anchor?.parentElement
      if (el === undefined || el === null) return
      rect = el.getBoundingClientRect()
    }
    const box = scrollEl.getBoundingClientRect()
    if (rect.bottom > box.bottom) scrollEl.scrollTop += rect.bottom - box.bottom
    else if (rect.top < box.top) scrollEl.scrollTop -= box.top - rect.top
  }

  // Unlock (mount / session switch) returns focus to the box, and owns the
  // reveal that comes with it. Lexical's focus() suppresses the browser's
  // scroll walk (preventScroll inside), so the reveal in our own scrollport
  // is ours to perform — switching to a longer draft otherwise leaves the
  // caret (restored at the draft's end) off screen.
  // After a tap (a sidebar row, a folder pick, a model pick) or on a phone
  // before any press, focus stays where it is: focusing the draft there raises
  // the on-screen keyboard; the user taps the draft to type.
  useEffect(() => {
    if (locked || editor === null || lastPressWasTouch()) return
    // Lexical's focus() restores the editor selection but never calls the DOM
    // focus itself; preventScroll keeps the conversation scrollport still.
    editor.getRootElement()?.focus({ preventScroll: true })
    editor.focus(() => { revealSelection() })
  }, [locked, sessionId, editor])

  // A persisted draft arrives AFTER the unlock effect: ConversationSession
  // adopts it in its own mount effect, and a parent's mount effect runs after
  // its children's. Reveal when the draft becomes non-empty so a restored long
  // draft does not stay at its head with the caret at its end. This effect does
  // not focus: send-clear, failed-send restore, and first-character transitions
  // must not steal focus from another control the user moved to.
  useEffect(() => {
    if (locked || draft === '') return
    revealSelection()
  }, [draft !== ''])

  // Wheel chaining on the draft scrollport, one lifetime (it is never
  // unmounted — the inert state renders the same element disabled). While the
  // capped box can still move in this direction, keep the native scroll; only
  // at its own edge forward the delta to the active conversation scrollport, so
  // a short draft never traps the gesture and a long draft stays scrollable.
  // Hero mounts have no host and keep native wheel scrolling.
  useEffect(() => {
    const el = scrollRef.current
    if (el === null) return
    const onWheel = (e: WheelEvent): void => {
      const host = el.closest('[data-conversation-scroll]')
      if (!(host instanceof HTMLElement) || e.deltaY === 0) return
      const atTop = el.scrollTop <= 0
      const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1
      if ((e.deltaY < 0 && !atTop) || (e.deltaY > 0 && !atEnd)) return
      e.preventDefault()
      host.scrollTop += e.deltaY
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => { el.removeEventListener('wheel', onWheel) }
  }, [])

  // Intake pre-check: an addition that would break
  // a projected limit is refused as a whole batch, announced immediately, and
  // never enters the rail — no more submit-time failure rolling the rail
  // back. The host enforces the same limits at submit for callers that bypass
  // this composer.
  const intakeImages = useCallback((files: readonly File[]): void => {
    if (addImages === undefined || files.length === 0) return
    const rejected = ((): string | null => {
      if (imageLimits !== undefined) {
        // Format precedes limits: a batch with
        // a non-image must announce the format problem, not a count or size
        // it could never pass anyway — addImages rejects it authoritatively.
        if (files.some(file => !(imageLimits.mediaTypes as readonly string[]).includes(file.type))) {
          return addImages(files)
        }
        const images = attachments.filter(attachment => attachment.kind === 'image')
        if (images.length + files.length > imageLimits.maxImagesPerMessage) {
          return t('image.tooMany', { count: imageLimits.maxImagesPerMessage })
        }
        if (files.some(file => file.size > imageLimits.maxImageBytes)) {
          return t('image.fileTooLarge', { size: imageSizeText(imageLimits.maxImageBytes) })
        }
        const total = images.reduce((sum, attachment) => sum + attachment.file.size, 0)
          + files.reduce((sum, file) => sum + file.size, 0)
        if (total > imageLimits.maxMessageImageBytes) {
          return t('image.totalTooLarge', { size: imageSizeText(imageLimits.maxMessageImageBytes) })
        }
      }
      return addImages(files)
    })()
    if (rejected !== null) showFailure(t('error.attachTitle'), rejected)
  }, [addImages, attachments, imageLimits, showFailure, t])

  // Non-image intake: duplicates are skipped silently, unsupported and
  // oversized files are announced by name, the per-message file count admits
  // the first files that fit, and every accepted file starts uploading at once.
  const intakeOtherFiles = useCallback((files: readonly File[]): void => {
    if (addFiles === undefined || fileIntake === undefined) {
      intakeImages(files)
      return
    }
    const key = (file: File): string => `${file.name}|${file.size}|${file.type}`
    const seen = new Set(attachments.map(attachment => key(attachment.file)))
    const fresh: File[] = []
    for (const file of files) {
      if (seen.has(key(file))) continue
      seen.add(key(file))
      fresh.push(file)
    }
    const accepts = (file: File): boolean => {
      const dot = file.name.lastIndexOf('.')
      const extension = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : ''
      return extension !== ''
        ? fileIntake.extensions.includes(extension)
        : fileIntake.mediaTypes.includes(file.type)
    }
    const unsupported = fresh.filter(file => !accepts(file))
    const oversized = fresh.filter(file => accepts(file) && file.size > fileIntake.maxFileBytes)
    let accepted = fresh.filter(file => accepts(file) && file.size <= fileIntake.maxFileBytes)
    const messages: string[] = []
    if (unsupported.length > 0) {
      messages.push(t('file.unsupported', { names: unsupported.map(file => file.name).join(', ') }))
    }
    if (oversized.length > 0) {
      messages.push(t('file.tooLarge', {
        size: imageSizeText(fileIntake.maxFileBytes),
        names: oversized.map(file => file.name).join(', '),
      }))
    }
    const drafts = attachments.filter(attachment => attachment.kind === 'file')
    const available = Math.max(0, fileIntake.maxFilesPerMessage - drafts.length)
    if (accepted.length > 0 && available === 0) {
      messages.push(t('file.tooMany', { count: fileIntake.maxFilesPerMessage }))
      accepted = []
    } else if (accepted.length > available) {
      messages.push(t('file.partial', { available, max: fileIntake.maxFilesPerMessage }))
      accepted = accepted.slice(0, available)
    }
    const total = drafts.reduce((sum, attachment) => sum + attachment.file.size, 0)
      + accepted.reduce((sum, file) => sum + file.size, 0)
    if (accepted.length > 0 && total > fileIntake.maxMessageFileBytes) {
      messages.push(t('file.totalTooLarge', { size: imageSizeText(fileIntake.maxMessageFileBytes) }))
      accepted = []
    }
    if (accepted.length > 0) {
      const rejected = addFiles(accepted)
      if (rejected !== null) messages.push(rejected)
    }
    if (messages.length > 0) showFailure(t('error.attachTitle'), messages.join(' '))
  }, [addFiles, attachments, fileIntake, intakeImages, showFailure, t])

  // One drop, paste, or pick: raster images keep the image pipeline; every
  // other file takes the upload path.
  const intakeAttachments = useCallback((files: readonly File[]): void => {
    if (files.length === 0) return
    const imageTypes: readonly string[] = imageLimits?.mediaTypes ?? ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
    const images = files.filter(file => imageTypes.includes(file.type))
    const others = files.filter(file => !imageTypes.includes(file.type))
    if (images.length > 0) intakeImages(images)
    if (others.length > 0) intakeOtherFiles(others)
  }, [imageLimits, intakeImages, intakeOtherFiles])

  // Files upload before sending; a draft cannot leave while one is in flight or failed.
  const filesBlockText = filesUploading ? t('file.waitUpload') : filesFailed ? t('file.failedUpload') : null

  const canAcceptDrop = !locked && !machineBusy && addImages !== undefined

  // Participant names (Æven + other members) for inline `@` ghost autocomplete in multi-user chats.
  const [chatMentionNames, setChatMentionNames] = useState<readonly string[]>([])
  useEffect(() => {
    if (sessionId === undefined || mentionNames === undefined) {
      setChatMentionNames([])
      return undefined
    }
    let cancelled = false
    void mentionNames().then((names) => {
      if (!cancelled) setChatMentionNames(names)
    }).catch(() => {
      if (!cancelled) setChatMentionNames([])
    })
    return () => { cancelled = true }
  }, [sessionId, mentionNames])

  // Claim ghost hint: rendered by CSS as generated content after the last
  // paragraph while the claim's args are blank (a hint implies a single-line
  // token draft). The translated per-command hint wins over the claim's own.
  const claimActive = (input?.phase === 'claimed' || input?.phase === 'submitting')
    && input.claim !== undefined && draft.startsWith(input.claim.token)
  const mentionGhost = useMemo(
    () => (claimActive ? null : matchMentionGhost(draft, chatMentionNames)),
    [claimActive, draft, chatMentionNames],
  )

  // The message suggested after the last turn, offered in grey while the draft is empty. One the user passed over by
  // sending something else stays hidden until the turn they started clears it, so it never shows again in between.
  const nextPrompt = useProjection('nextPrompt', text => text ?? null)
  const nextPromptEnabled = useNextPromptEnabled(enabled => enabled)
  const [passedOver, setPassedOver] = useState<string | null>(null)
  useEffect(() => { if (nextPrompt === null) setPassedOver(null) }, [nextPrompt])
  useEffect(() => { setPassedOver(null) }, [sessionId])
  /** Whether this session's last send on a touch screen took the focus from the draft, which has not had it since. */
  const sentAway = useRef(false)
  /** Whether the draft holds the focus, as its own focus and blur events report it. */
  const draftFocused = useRef(false)
  useEffect(() => { sentAway.current = false }, [sessionId])
  const suggestion = nextPromptEnabled && nextPrompt !== passedOver && placeholder === undefined && editable && !running
    && draft === '' && attachments.length === 0 && !claimActive
    ? nextPrompt
    : null
  const acceptSuggestion = (): boolean => {
    if (suggestion === null || keyboard === undefined) return false
    return keyboard.insertText(suggestion, { start: 0, end: 0, draftRev: keyboard.snapshot.draftRev })
  }
  const passOver = (): void => { if (!empty) setPassedOver(nextPrompt) }

  // The keymap handlers read live bar state through this ref so the editor
  // registration survives re-renders without re-arming per keystroke.
  const gate = useRef({
    locked, machineBusy, canSteerQueue, running, subagent, resolveSubmitMode, intakeAttachments, filesBlockText, sendBlocked, mentionGhost,
    acceptSuggestion, passOver,
  })
  gate.current = {
    locked, machineBusy, canSteerQueue, running, subagent, resolveSubmitMode, intakeAttachments, filesBlockText, sendBlocked, mentionGhost,
    acceptSuggestion, passOver,
  }

  useEffect(() => {
    if (editor === null || keyboard === undefined) return
    return registerComposerKeymap(editor, {
      arbitrate: (key, composing) => keyboard.arbitrate(key, composing),
      acceptGhost: () => {
        const g = gate.current
        if (g.locked || g.machineBusy) return false
        if (g.mentionGhost === null) return g.acceptSuggestion()
        const sel = keyboard.caretSpan()
        if (sel.start !== sel.end || sel.end !== g.mentionGhost.end) return false
        const applied = keyboard.insertText(g.mentionGhost.replacement, {
          start: g.mentionGhost.start,
          end: g.mentionGhost.end,
          draftRev: keyboard.snapshot.draftRev,
        })
        if (applied) keyboard.arbitrate('escape', false)
        return applied
      },
      space: () => {
        if (gate.current.machineBusy || gate.current.locked) return false
        return keyboard.space()
      },
      dismissPopup: () => { keyboard.dismissPopup() },
      canSubmit: () => !gate.current.locked && !gate.current.machineBusy,
      submit: (accelerated) => {
        const g = gate.current
        // Empty-draft accelerated Enter acts on the queue instead of the
        // (empty) draft: the machine rejects empty drafts, so the gesture
        // steers every still-pending queued message into the running turn.
        if (accelerated && g.canSteerQueue) {
          keyboard.steerQueue()
          return
        }
        if (g.filesBlockText !== null) {
          g.sendBlocked(g.filesBlockText)
          return
        }
        g.passOver()
        keyboard.submit(g.resolveSubmitMode(
          g.running,
          accelerated ? 'accelerated' : 'enter',
          g.subagent === null,
        ))
        if (leaveFieldOnTouch()) sentAway.current = true
      },
      intakeFiles: (files) => { gate.current.intakeAttachments(files) },
      pasteText: (text) => {
        if (gate.current.machineBusy || gate.current.locked) return
        keyboard.paste(text)
      },
    })
  }, [editor, keyboard])

  // Button presses steal focus from the editor; suppress at mousedown so
  // typing continues seamlessly. Lexical's focus() carries preventScroll and
  // restores the previous selection, so no reveal is needed: the caret has
  // not moved, and the next keystroke gets the browser's native one. A touch
  // or pen press leaves focus where it is: focusing the draft from a tap
  // raises the on-screen keyboard over the popup the button opens.
  const keepFocus = (e: MouseEvent<HTMLElement>): void => {
    e.preventDefault()
    if (lastPressWasTouch()) return
    editor?.getRootElement()?.focus({ preventScroll: true })
  }

  // The attach menu: one flat list, no group headings, holding only what the
  // row and the Options popup do not already offer. Each glyph is sized by the
  // primitive's own 16px icon box and carries the row's ink (`.addIcon`), and
  // no row carries a trailing description — its label names the action.
  const addItems: MenuEntry[] = [
    { id: 'file', label: t('add.file'), icon: <IconPaperclipOutline16 className={css.addIcon} />, disabled: addImages === undefined && addFiles === undefined },
    { id: 'camera', label: t('add.camera'), icon: <IconLucideCamera className={css.addIcon} />, disabled: addImages === undefined },
    { id: 'goal', label: t('add.goal'), icon: <IconGoalOutline16 className={css.addIcon} /> },
    { id: 'plan', label: t('add.plan'), icon: <IconListPenOutline16 className={css.addIcon} /> },
    { id: 'swarm', label: t('add.swarm'), icon: <IconLucideBees className={css.addIcon} /> },
    { id: 'megacook', label: t('add.megacook'), icon: <IconLucideChefHat className={css.addIcon} /> },
  ]

  const selectAddItem = (id: string): void => {
    setAddOpen(false)
    if (id === 'file') {
      fileInputRef.current?.click()
      return
    }
    // The camera fills the draft itself, so it needs no command claim and no caret.
    if (id === 'camera') {
      setCameraOpen(true)
      return
    }
    if (id === 'megacook') {
      setMegacookAcknowledged(false)
      setMegacookConfirm(true)
      return
    }
    runAddCommand(id)
  }

  const runAddCommand = (id: string): void => {
    if (sessionId === undefined || invokeCommand === undefined || addSelection.current === null) return
    reportCommand(invokeCommand(id, addSelection.current))
  }

  const closeMegacookConfirm = (): void => {
    setMegacookAcknowledged(false)
    setMegacookConfirm(false)
  }

  // The no-session Workspace trigger: the resident editable div acts as the
  // picker trigger for keyboard users (no editor is bound in this state).
  const onWorkspaceKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (!workspaceTrigger) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onRequestWorkspace()
    }
  }

  // An ordinary running session keeps Stop while the composer is empty or
  // owner-blocked; an actionable draft gets the existing Queue action. A
  // continuable child keeps Send primary and exposes Stop independently.
  const primaryStops = running && subagent === null && (empty || blocked !== undefined)
  const interruptible = running && continuable
  const primaryLabel = primaryStops ? t('input.stop') : t('input.send')
  const onPrimary = (): void => {
    if (primaryStops) {
      stop?.()
      return
    }
    if (inputActions === undefined) return // absent machine: the button is disabled
    // A send in flight keeps the button's look (aria-busy) and drops the press.
    if (machineBusy) return
    if (filesBlockText !== null) {
      sendBlocked(filesBlockText)
      return
    }
    /* v8 ignore next -- defensive: the primary button is disabled while empty||disabled, so a click cannot reach the false arm. */
    if (empty || disabled) return
    // The button is the plain-Enter gesture: during a running turn it follows the Queue/Steer preference.
    passOver()
    keyboard.submit(resolveSubmitMode(running, 'enter', subagent === null))
    if (leaveFieldOnTouch()) sentAway.current = true
  }

  const rawHint = claimActive && input.claim.hint !== undefined
    && draft.slice(input.claim.token.length).trim() === ''
    ? input.claim.hint
    : null
  const hint = ((): string | null => {
    if (rawHint === null) return mentionGhost?.suffix ?? null
    // Claim tokens have the `/name ` format (trailing space); trim to the bare name.
    const commandName = input?.claim?.token.slice(1).trim() ?? ''
    const hintKey = `hint.${commandName === 'goal' && hasGoal ? 'goal.active' : commandName}`
    // Dynamic lookup by claimed command name: unknown commands miss the
    // dictionary and keep the machine's own hint, so the call is wide.
    const translated = (t as Translate)(hintKey)
    return translated !== hintKey ? translated : rawHint
  })()

  // A press on the grey text focuses the draft, as anywhere in it; one that begins while the draft has focus takes the
  // suggestion. The press itself moves the focus, so where it was is read first. A draft that lost the focus to its own
  // send on a touch screen counts as focused until it is focused again: the suggestion answers that send's reply.
  const pressedFocused = useRef(false)
  const beginSuggestionPress = (e: MouseEvent<HTMLElement>): void => {
    pressedFocused.current = sentAway.current || draftFocused.current
    sentAway.current = false
    keepFocus(e)
  }
  const pressSuggestion = (): void => {
    if (pressedFocused.current) acceptSuggestion()
    editor?.getRootElement()?.focus({ preventScroll: true })
    editor?.focus()
  }

  const shortcutHintFits = useShortcutHintFits()
  const placeholderText = placeholder ?? (parentOffline
    ? t('placeholder.parentOffline')
    : disabled
      ? t('placeholder.unavailable')
      // The steer hint deliberately outranks the plan placeholder:
      // while it shows, the whole-queue gesture is genuinely available
      // (the gate never consults plan mode), so the actionable hint wins.
      : canSteerQueue && shortcutHintFits
        ? t('placeholder.steerQueue')
        : planActive ? t('placeholder.plan') : t('placeholder.default'))

  return (
    <div className={clsx(css.root, variant === 'hero' && css.hero)}>
      {failure !== null && (
        <Modal
          open
          onClose={dismissFailure}
          closeLabel={t('error.close')}
          title={failure.title}
          description={failure.text}
          children={failure.detail === undefined ? undefined : <p className={css.failureDetail}>{failure.detail}</p>}
          footer={<Button variant="primary" className={css.failureAction} onClick={dismissFailure}>{t('error.dismiss')}</Button>}
        />
      )}
      <RiskConfirmation
        open={megacookConfirm}
        title={t('megacook.confirm.title')}
        description={t('megacook.confirm.description')}
        acknowledgeLabel={t('access.confirm.acknowledge')}
        cancelLabel={t('access.confirm.cancel')}
        closeLabel={t('error.close')}
        confirmLabel={t('megacook.confirm.start')}
        acknowledged={megacookAcknowledged}
        onAcknowledgedChange={setMegacookAcknowledged}
        onCancel={closeMegacookConfirm}
        onConfirm={() => {
          if (!megacookAcknowledged) return
          closeMegacookConfirm()
          runAddCommand('megacook')
        }}
      />
      {notice?.level === 'info' && (
        <div className={css.notice} role="status">
          {notice.text}
        </div>
      )}
      {/* Trigger clicks land on the card, not the editor: the toolbar row's
          disabled controls swallow clicks otherwise (the CSS state disarms
          their pointer events), so the WHOLE capsule is the pick target.
          pointerdown stops here so the Menu's outside-close cannot race the
          click's reopen (close-then-open flickers the chip's open echo). */}
      <div
        ref={cardRef}
        className={clsx(css.card, workspaceTrigger && css.cardWorkspaceTrigger)}
        data-composer-card
        onClick={workspaceTrigger ? onRequestWorkspace : undefined}
        onPointerDown={workspaceTrigger ? (e) => { e.stopPropagation() } : undefined}
      >
        {sessionId !== undefined && (
          <div ref={overlayRef} className={css.overlayAnchor}>{renderSlot('conversation.input.overlay', {})}</div>
        )}
        {accessory !== undefined && <div className={css.accessory}>{accessory}</div>}
        {renderSlot('conversation.input.attachments', {
          attachments,
          canAcceptDrop,
          onAddFiles: intakeAttachments,
          onRemoveAttachment: (id) => { removeImage?.(id) },
          dropLimits: fileIntake !== undefined
            ? { count: fileIntake.maxFilesPerMessage, size: imageSizeText(fileIntake.maxFileBytes) }
            : imageLimits === undefined ? undefined : {
              count: imageLimits.maxImagesPerMessage,
              size: imageSizeText(imageLimits.maxImageBytes),
            },
        })}
        {/* One scrollport, one text surface: the contenteditable grows with
            its content and .scroll — capped at 14 lines in CSS — is the only
            thing that scrolls. Chips are decorator portals inside the same
            surface, so wrapping, caret geometry, and scrolling are the
            browser's own. */}
        <div ref={scrollRef} className={clsx(css.scroll, 'no-scrollbar')} data-input-scroll>
          <div className={css.grow}>
            <ComposerContentEditable
              editor={workspaceTrigger ? null : editor}
              editable={editable}
              className={clsx(css.input, editorDisabled && css.inputDisabled)}
              data-phase={input?.phase ?? 'inert'}
              aria-disabled={editorDisabled || undefined}
              data-placeholder={placeholderText}
              onFocus={() => { draftFocused.current = true; sentAway.current = false }}
              onBlur={() => { draftFocused.current = false }}
              // The placeholder was the textarea's accessible name; a div's
              // data attribute is not, so the label restores it.
              aria-label={workspaceTrigger ? t('hero.chooseWorkspace') : placeholderText}
              aria-placeholder={suggestion ?? undefined}
              aria-haspopup={workspaceTrigger ? 'menu' : undefined}
              aria-expanded={workspaceTrigger ? workspacePickerOpen : undefined}
              tabIndex={workspaceTrigger ? 0 : undefined}
              onKeyDown={workspaceTrigger ? onWorkspaceKeyDown : undefined}
              style={hint === null ? undefined : { '--avn-composer-hint': JSON.stringify(hint) } as CSSProperties}
            />
            {draft === '' && attachments.length === 0 && !claimActive && (
              <div
                aria-hidden
                className={clsx(css.placeholder, suggestion !== null && css.suggestion)}
                data-composer-placeholder
                onMouseDown={suggestion === null ? undefined : beginSuggestionPress}
                onClick={suggestion === null ? undefined : pressSuggestion}
              >
                {suggestion ?? placeholderText}
              </div>
            )}
            <DecoratorPortals editor={workspaceTrigger ? null : editor} />
          </div>
        </div>
        <div className={css.row} data-activity={activity ? '' : undefined}>
          <div className={css.tools}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className={css.fileInput}
              onChange={(event) => {
                intakeAttachments(Array.from(event.currentTarget.files ?? []))
                event.currentTarget.value = ''
              }}
            />
            <Menu
              open={addOpen}
              items={addItems}
              onSelect={selectAddItem}
              onClose={() => { setAddOpen(false) }}
              side="top"
              portal
              anchor={<Tooltip label={t('add.aria')} side="top-start">
                <button
                  type="button"
                  className={css.add}
                  aria-label={t('add.aria')}
                  aria-haspopup="menu"
                  aria-expanded={addOpen}
                  disabled={locked || invokeCommand === undefined}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    addSelection.current = keyboard?.caretSpan() ?? null
                    setAddOpen(!addOpen)
                  }}
                >
                  <IconPlusOutline20 />
                </button>
              </Tooltip>}
            />
            {/* Options: the reference client seats its settings-2 disc beside
                attach, ahead of the mode chips, and holds the permission mode
                and context occupancy the row used to carry. */}
            <ComposerOptions
              permissions={permissions}
              locked={locked}
              command={command}
              onImageModel={invokeCommand === undefined ? undefined : (anchor) => {
                // The picker's decoration path reads no draft span; a control
                // that finds no live caret still hands one at the draft's end,
                // so the generic control path stays meaningful.
                const span = keyboard?.caretSpan() ?? { start: draft.length, end: draft.length }
                reportCommand(invokeCommand('image-model', span, anchor))
              }}
              onVideoModel={invokeCommand === undefined ? undefined : (anchor) => {
                // The picker's decoration path reads no draft span; a control
                // that finds no live caret still hands one at the draft's end,
                // so the generic control path stays meaningful.
                const span = keyboard?.caretSpan() ?? { start: draft.length, end: draft.length }
                reportCommand(invokeCommand('video-model', span, anchor))
              }}
              useProjection={useProjection}
              keepFocus={keepFocus}
              overlayRef={overlayRef}
              optionsSlot={sessionId === undefined ? undefined : renderSlot('conversation.input.options', {})}
              modelSlot={sessionId === undefined ? undefined : renderSlot('conversation.input.model', { locked: modelSeatLocked, placement: 'menu' })}
              t={t}
            />
            <div className={css.modes}>
              {sessionId === undefined ? null : renderSlot('conversation.input.plan', { locked })}
            </div>
            {input === undefined || sessionId === undefined
              ? null
              : renderSlot('conversation.input.left', {})}
          </div>
          <div className={css.trailing}>
            {input === undefined || sessionId === undefined
              ? null
              : renderSlot('conversation.input.right', {})}
            {sessionId === undefined ? null : renderSlot('conversation.input.model', { locked: modelSeatLocked, placement: 'composer' })}
            {sessionId === undefined ? null : (
              <div className={css.activity}>{renderSlot('conversation.input.activity', { locked, onActiveChange: setActivity })}</div>
            )}
            <Tooltip label={primaryLabel} side="top-end">
              <button
                type="button"
                className={css.primary}
                aria-label={primaryLabel}
                disabled={primaryStops ? stop === undefined : empty || disabled}
                aria-busy={(!primaryStops && machineBusy) || undefined}
                onMouseDown={keepFocus}
                onClick={onPrimary}
              >
                {primaryStops ? (
                  <IconStopFill20 />
                ) : (
                  <IconArrowUpOutline20 />
                )}
              </button>
            </Tooltip>
            {/* The independent Stop holds the trailing seat every other running session gives Stop. */}
            {interruptible && (
              <Tooltip label={t('input.stop')} side="top-end">
                <button
                  type="button"
                  className={css.primary}
                  aria-label={t('input.stop')}
                  disabled={stop === undefined}
                  onMouseDown={keepFocus}
                  onClick={stop}
                >
                  <IconStopFill20 />
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
      <CameraDialog
        open={cameraOpen}
        onClose={() => { setCameraOpen(false) }}
        onCapture={intakeImages}
        onCaptureClip={(file) => { intakeOtherFiles([file]) }}
        canRecordClip={addFiles !== undefined && fileIntake !== undefined}
        t={t}
      />
      {variant === 'composer' && input !== undefined && sessionId !== undefined
        ? renderSlot('conversation.composer.dock', {})
        : null}
    </div>
  )
})
