import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MemberNamesContext } from './member-names.ts'
import type { CSSProperties, ReactNode, Ref } from 'react'
import type { PendingSubmission, SessionSnapshot } from '@aeven/api-session-controller/client'
import type {
  MessageFileSource, MessageImageSource, ModelRetryNode, TurnErrorNode, UserMessageNode,
} from '@aeven/client-ui-conversation/client'
import { SessionSeq } from '@aeven/session/types'
import {
  Button, IconCheckOutline16, IconCloseOutline16, IconEditOutline16, IconRefreshOutline16, IconSendOutline14, IconTrashOutline16,
  JsonBlock, Modal, projectUserText, StateDot, Tooltip, useSafetyActions, useTextAnimation,
} from '@aeven/client-ui-primitives'
import type { ChatNodeOwnerProps, ChatNodeViewProps, ChatViewInjected, ChatViewSlotProps } from '../contract/slots.ts'
import type { ChatKey } from '../locale.ts'
import { CompactionItem } from './CompactionItem.tsx'
import { ContextInjectionRow } from './ContextInjectionRow.tsx'
import { EditIconActions, MessageIconActions } from './MessageIconActions.tsx'
import css from './MessageItem.module.css'

function previewImage(image: PendingSubmission['images'][number]): MessageImageSource {
  return { preview: {
    url: image.previewUrl,
    ...(image.name === undefined ? {} : { name: image.name }),
    ...(image.width === undefined ? {} : { width: image.width }),
    ...(image.height === undefined ? {} : { height: image.height }),
  } }
}

type UserImage = Extract<UserMessageNode['content'][number], { type: 'image' }>
type UserFile = Extract<UserMessageNode['content'][number], { type: 'file' }>

function contentParts(content: readonly unknown[]): {
  text: string
  images: { attachment: UserImage['attachment'] }[]
  files: { attachment: UserFile['attachment'] }[]
  rest: unknown[]
} {
  const texts: string[] = []
  const images: { attachment: UserImage['attachment'] }[] = []
  const files: { attachment: UserFile['attachment'] }[] = []
  const rest: unknown[] = []
  for (const block of content) {
    const b = block as { type?: string; text?: string; attachment?: unknown }
    if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text)
    else if (b.type === 'image' && b.attachment !== undefined) {
      images.push({ attachment: (b as UserImage).attachment })
    }
    else if (b.type === 'file' && b.attachment !== undefined) files.push({ attachment: (b as UserFile).attachment })
    else rest.push(block)
  }
  return { text: texts.join(''), images, files, rest }
}

/** Failure code of a request refused by the account's plan or credit (`@aeven/llm` `QUOTA_EXCEEDED_CODE`). */
const QUOTA_CODE = 'QUOTA'

function retrySeconds(milliseconds: number): number {
  return Math.max(1, Math.ceil(milliseconds / 1_000))
}

interface RetryCountdown {
  deadline: number
  seconds: number
}

/** Copy group of a retried request: the retryable subset of {@link TurnFailureKind}. */
type RetryKind = 'connection' | 'busy' | 'other'

function retryKind(code: string | undefined): RetryKind {
  const kind = turnFailureKind(code)
  return kind === 'connection' || kind === 'busy' ? kind : 'other'
}

function ModelRetryItem({ node, active, t }: {
  node: ModelRetryNode
  active: boolean
  t: ChatViewSlotProps['t']
}) {
  // Anchor the host-scheduled delay to this browser's first render of the
  // retry node. Host event time and Date.now() may belong to different clocks.
  const deadline = useMemo(() => Date.now() + node.delayMs, [node.delayMs, node.seq])
  const scheduledSeconds = retrySeconds(node.delayMs)
  const [countdown, setCountdown] = useState<RetryCountdown>(() => ({
    deadline,
    seconds: retrySeconds(deadline - Date.now()),
  }))
  const remainingSeconds = countdown.deadline === deadline
    ? countdown.seconds
    : retrySeconds(deadline - Date.now())

  useEffect(() => {
    if (!active) return
    const updateCountdown = (): number => {
      const next = retrySeconds(deadline - Date.now())
      setCountdown(current => (
        current.deadline === deadline && current.seconds === next
          ? current
          : { deadline, seconds: next }
      ))
      return next
    }
    if (updateCountdown() === 1) return
    const timer = window.setInterval(() => {
      if (updateCountdown() === 1) window.clearInterval(timer)
    }, 250)
    return () => { window.clearInterval(timer) }
  }, [active, deadline])

  const kind = retryKind(node.failure.code)
  const label = node.retryState === 'cancelled'
    ? t('message.retry.cancelled')
    : active || node.retryState === 'scheduled'
      ? t(`message.retry.${kind}.waiting`, { seconds: active ? remainingSeconds : scheduledSeconds })
      : t(`message.retry.${kind}.done`)
  const attempt = node.mode === 'normal'
    ? t('message.retry.attempt', { retry: node.retry, maximum: node.maxRetries })
    : t('message.retry.attemptUnbounded', { retry: node.retry })

  return (
    <details className={css.retryRow} data-active={active || undefined}>
      <summary className={css.retrySummary} title={node.failure.message}>
        <IconRefreshOutline16 size={14} className={css.retryIcon} />
        <span className={css.retryText} role="status">{label}</span>
      </summary>
      <div className={css.retryDetails}>
        <p className={css.retryDetailText}>{t(`message.retry.${kind}.detail`)}</p>
        <span className={css.retryAttempt}>{attempt}</span>
      </div>
    </details>
  )
}

/** Plain-language copy group for a terminal failure code. */
type TurnFailureKind = 'quota' | 'tooLong' | 'signedOut' | 'busy' | 'connection' | 'model' | 'other'

/**
 * Group a recorded failure code under the copy a reader understands. Codes are
 * the `@aeven/llm` and Aeven gateway codes a provider records on `turn/end`.
 */
function turnFailureKind(code: string | undefined): TurnFailureKind {
  switch (code) {
    case QUOTA_CODE:
      return 'quota'
    case 'CONTEXT_WINDOW_EXCEEDED':
    case 'MESSAGE_COUNT_EXCEEDED':
      return 'tooLong'
    case 'AUTH':
    case 'MISSING_CREDENTIAL':
    case 'INVALID_CREDENTIAL':
      return 'signedOut'
    case 'RATE_LIMIT':
    case 'RATE_LIMITED':
    case 'CONCURRENCY_LIMITED':
      return 'busy'
    case 'TRANSPORT':
    case 'TIMEOUT':
    case 'SERVER':
    case 'INTERNAL':
    case 'PROVIDER_ERROR':
    case 'PROVIDER_TIMEOUT':
    case 'PROVIDER_UNAVAILABLE':
      return 'connection'
    case 'UNKNOWN_MODEL':
      return 'model'
    default:
      return 'other'
  }
}

/** Title and body copy per failure group. */
const TURN_FAILURE_COPY = {
  quota: { title: 'turnError.quota.title', body: 'turnError.quota.body' },
  tooLong: { title: 'turnError.tooLong.title', body: 'turnError.tooLong.body' },
  signedOut: { title: 'turnError.signedOut.title', body: 'turnError.signedOut.body' },
  busy: { title: 'turnError.busy.title', body: 'turnError.busy.body' },
  connection: { title: 'turnError.connection.title', body: 'turnError.connection.body' },
  model: { title: 'turnError.model.title', body: 'turnError.model.body' },
  other: { title: 'turnError.other.title', body: 'turnError.other.body' },
} as const satisfies Record<TurnFailureKind, { title: ChatKey; body: ChatKey }>

/** Failures this page already showed and the reader closed, keyed by {@link failureKey}. */
const dismissedFailures = new Set<string>()

function failureKey(node: TurnErrorNode, nodeKey: string): string {
  return `${nodeKey}@${node.seq}@${node.time}`
}

/**
 * Popup for the latest turn's terminal failure, in plain language. Try again
 * continues the Session on top of the failed turn, so its transcript and work
 * stay. A plan-limit failure with a plan picker offers only that picker; the
 * close button still dismisses it.
 */
function TurnErrorDialog({ node, retryTurn, openPlans, onClose, t }: {
  node: TurnErrorNode
  retryTurn: ChatNodeOwnerProps['retryTurn']
  openPlans: ChatNodeOwnerProps['openPlans']
  onClose: () => void
  t: ChatViewSlotProps['t']
}) {
  const [busy, setBusy] = useState(false)
  const kind = turnFailureKind(node.code)
  const plans = kind === 'quota' ? openPlans : undefined
  const retry = retryTurn === undefined
    ? undefined
    : async (): Promise<void> => {
      setBusy(true)
      try {
        // An accepted retry starts a later turn, which unmounts this dialog.
        await retryTurn()
      } catch {
        // The session face mirrors the refusal into the composer's error line; the dialog stays for another try.
        setBusy(false)
      }
    }
  return (
    <Modal
      open
      onClose={onClose}
      closeLabel={t('turnError.close')}
      title={t(TURN_FAILURE_COPY[kind].title)}
      description={t(TURN_FAILURE_COPY[kind].body)}
      // A failure without its own copy shows the recorded cause, so it is never hidden behind a generic line.
      children={kind === 'other' && node.message !== '' ? <p className={css.turnErrorMessage}>{node.message}</p> : undefined}
      footer={(
        <>
          {plans === undefined && (
            <Button variant="outline" className={css.modalAction} onClick={onClose}>{t('turnError.dismiss')}</Button>
          )}
          {plans === undefined && retry !== undefined && (
            <Button
              variant="primary"
              className={css.modalAction}
              aria-busy={busy || undefined}
              onClick={() => { if (!busy) void retry() }}
            >
              {t('turnError.retry')}
            </Button>
          )}
          {plans !== undefined && (
            <Button
              variant="primary"
              className={css.modalAction}
              onClick={() => { onClose(); plans() }}
            >
              {t('turnError.plans')}
            </Button>
          )}
        </>
      )}
    />
  )
}

/** Persistent, turn-positioned notice for a turn ended at the output-token cap. */
function TurnMaxTokensItem({ t }: {
  t: ChatViewSlotProps['t']
}) {
  return (
    <div className={css.turnErrorRow} role="status">
      <StateDot state="warning" className={css.turnErrorDot} />
      <div className={css.turnErrorCopy}>
        <span className={css.maxTokensTitle}>{t('message.maxTokens')}</span>
        <span className={css.turnErrorMessage}>{t('message.maxTokens.hint')}</span>
      </div>
    </div>
  )
}

/** `rpcId` of a user or steering source; absent for messages no prompt originated. */
function sourceRpcId(source: unknown): string | undefined {
  if (typeof source !== 'object' || source === null) return undefined
  const rpcId = (source as { rpcId?: unknown }).rpcId
  return typeof rpcId === 'string' ? rpcId : undefined
}

/** Another account that sent a message the reader reads, as a shared project's chat shows it. */
export interface OtherSender {
  /** The sender's account id. */
  readonly account: string
  readonly name: string | undefined
  readonly image: string | undefined
}

/**
 * The sender of a person's message when it is another account than the signed-in reader, as in a shared project's
 * chat; the name falls back to the one the sender's client reported.
 * @param source - the message's source.
 * @param reader - the reader's account id, absent while nobody is signed in.
 * @returns the sender, or undefined for the reader's own message or one that records no sender.
 */
export function otherSender(source: unknown, reader: string | undefined): OtherSender | undefined {
  if (reader === undefined || typeof source !== 'object' || source === null) return undefined
  const { sender, clientDisplayName } = source as {
    sender?: { account?: unknown; name?: unknown; image?: unknown }
    clientDisplayName?: unknown
  }
  if (sender === undefined || typeof sender.account !== 'string' || sender.account === reader) return undefined
  const name = typeof sender.name === 'string' ? sender.name : typeof clientDisplayName === 'string' ? clientDisplayName : undefined
  return { account: sender.account, name, image: typeof sender.image === 'string' ? sender.image : undefined }
}

/**
 * The signed-in reader's account id, as the Æven page publishes it.
 * @returns the id, or undefined while nobody is signed in.
 */
export function readerAccount(): string | undefined {
  return (globalThis as { __AVN_AEVEN_READER__?: { readonly userId?: string } }).__AVN_AEVEN_READER__?.userId
}

/**
 * Whether the reader blocked the sender of a message, which leaves the message out. Only the iPhone and iPad app has
 * blocked people; everywhere else the answer is no.
 * @param sender - the sender, absent for the reader's own message.
 * @returns whether the message is left out.
 */
function useSenderBlocked(sender: OtherSender | undefined): boolean {
  const safety = useSafetyActions()
  return sender !== undefined && safety?.blocked.has(sender.account) === true
}

/** Another member's picture beside their name, or the first letter of the name while there is none or it fails. */
function SenderPicture({ sender }: { sender: OtherSender }): ReactNode {
  const [failed, setFailed] = useState(false)
  if (sender.image !== undefined && !failed) {
    return <img className={css.senderPicture} src={sender.image} alt="" draggable="false" onError={() => { setFailed(true) }} />
  }
  const [initial = ''] = sender.name?.trim() ?? ''
  return <span className={css.senderPicture} aria-hidden="true">{initial.toUpperCase()}</span>
}

/**
 * Milliseconds since the local send a row stands for, latched at mount, or
 * null when the row stands for no pending send (history, or another surface's
 * message). Every row that renders one submission (its echo, the Host queue or
 * steering row, the durable message, the pending and real Turn headers) starts
 * its fade at this elapsed time, so remounts and replacements continue one
 * fade instead of restarting it. The user's text-animation preference turns
 * the fade off.
 * @param sentAt - client time of the still-pending echo's send, or undefined without one.
 * @returns the elapsed milliseconds, or null without a pending send or with text animation off.
 */
export function useArrivalAge(sentAt: number | undefined): number | null {
  const animate = useTextAnimation()
  const ageRef = useRef<number | null | undefined>(undefined)
  if (ageRef.current === undefined) ageRef.current = sentAt === undefined ? null : Math.max(0, Date.now() - sentAt)
  return animate ? ageRef.current : null
}

/**
 * Fade-in class and negative animation delay for a row that continues a send's fade.
 * @param age - {@link useArrivalAge} result.
 * @returns the class name and inline style; both undefined without a pending send.
 */
export function arrivalFade(age: number | null): { className?: string | undefined; style?: CSSProperties | undefined } {
  return age === null ? {} : { className: css.enter, style: { animationDelay: `-${age}ms` } }
}

/** Right-aligned bubble shared by user and steering rows; another member's message sits on the left under its sender. */
function UserStyleBubble({
  content, renderMessageImages, actions, pending = false, echo = false, queued = false,
  arrivalAge = null, body, bubbleRef, referenceLabels = [], skillNames = [],
  previewImages, previewFiles, turn, editor = false, sender, t,
}: {
  content: readonly unknown[]
  /** Another account that sent the message, in a shared project's chat. */
  sender?: OtherSender | undefined
  /** Turn the message belongs to; the attachment preview navigates all of it. */
  turn?: number | undefined
  /** Receives the text bubble element, as the inline editor reads its height. */
  bubbleRef?: Ref<HTMLDivElement>

  renderMessageImages: ChatNodeOwnerProps['renderMessageImages']
  /** Optional IconActions (or similar) below the bubble; receives the joined text. */
  actions?: (text: string) => ReactNode
  /** Whether this is the Host-authoritative pre-admission steering projection. */
  pending?: boolean
  /** Whether this is a local submission echo (invisible marker; the echo renders exactly like its durable replacement). */
  echo?: boolean
  /** Whether the message waits in the Host queue for the running turn to end. */
  queued?: boolean
  /** Elapsed time of the send this row stands for ({@link useArrivalAge}); null renders without a fade. */
  arrivalAge?: number | null
  /** Replaces the text bubble, as the inline editor of a queued message does. */
  body?: ReactNode
  /** Whether `body` is the prompt's own inline editor, which widens the stack to the conversation column. */
  editor?: boolean
  /** Exact session mention labels associated by the adjacent recall node. */
  referenceLabels?: readonly string[]
  /** Skill names the step's `skill-invocation` injections loaded for this message. */
  skillNames?: readonly string[]
  /** Local submission-echo previews replacing the content-derived image group. */
  previewImages?: readonly MessageImageSource[]
  /** Local submission-echo files replacing the content-derived file group. */
  previewFiles?: readonly MessageFileSource[]
  t: ChatViewSlotProps['t']
}): ReactNode {
  const memberNames = useContext(MemberNamesContext)
  const { text, images: contentImages, files: contentFiles, rest } = contentParts(content)
  const images = previewImages ?? contentImages
  const files = previewFiles ?? contentFiles
  const truncated = (total: number): string => t('json.truncated', { total })
  const showBubble = text !== '' || rest.length > 0
  const attachmentCount = images.length + files.length
  const fade = arrivalFade(arrivalAge)
  const bubbleContent = <>
    {projectUserText(text, referenceLabels, skillNames, 'skill', memberNames)}
    {rest.map((block, i) => <JsonBlock key={i} label={t('message.extraBlock')} payload={block} truncatedLabel={truncated} />)}
  </>
  return (
    <div
      className={fade.className === undefined ? css.userRow : `${css.userRow} ${fade.className}`}
      style={fade.style}
      data-pending-steering={pending || undefined}
      data-submission-echo={echo || undefined}
      data-queued={queued || undefined}
      data-sender={sender === undefined ? undefined : 'other'}
    >
      {sender !== undefined && (
        <div className={css.senderLine}>
          <SenderPicture sender={sender} />
          {sender.name !== undefined && <span className={css.senderName}>{sender.name}</span>}
        </div>
      )}
      <div className={css.userStack} data-attachments={attachmentCount > 0 ? Math.min(attachmentCount, 5) : undefined} data-editor={editor ? '' : undefined}>
        {attachmentCount > 0
          ? <>
            {/* The attachment tray and the text share one card; an open editor sits below it. */}
            <div className={css.attachmentCard}>
              {renderMessageImages({ images, files, align: 'end', layout: 'tray', turn })}
              {body === undefined && (showBubble
                ? <div ref={bubbleRef} className={css.cardText}>{bubbleContent}</div>
                : <div className={css.cardFoot} />)}
            </div>
            {body}
          </>
          : body ?? (showBubble && <div ref={bubbleRef} className={css.bubble}>{bubbleContent}</div>)}
        {referenceLabels.length > 0 && (
          <div className={css.referenceSummary}>
            {t('message.referenceSummary', { labels: referenceLabels.join(t('message.referenceSeparator')) })}
          </div>
        )}
      </div>
      {actions?.(text)}
    </div>
  )
}

/**
 * Render one Host-authoritative pending steering item with the same visual
 * language as its eventual durable transcript node.
 * @param props - Pending message content and conversation translator.
 * @returns the pending steering bubble.
 */
export function PendingSteeringBubble({ content, source, sentAt, renderMessageImages, t }: {
  content: readonly unknown[]
  /** The message's source as the queue names it; another member's message shows under that member's name. */
  source: { readonly sender?: unknown }
  /** Send time of the local echo this row replaces, when one is still pending. */
  sentAt?: number | undefined
  renderMessageImages: ChatNodeOwnerProps['renderMessageImages']
  t: ChatViewSlotProps['t']
}): ReactNode {
  const arrivalAge = useArrivalAge(sentAt)
  const sender = useMemo(() => otherSender(source, readerAccount()), [source])
  const blocked = useSenderBlocked(sender)
  if (blocked) return null
  return (
    <UserStyleBubble
      content={content}
      renderMessageImages={renderMessageImages}
      arrivalAge={arrivalAge}
      pending
      sender={sender}
      t={t}
      actions={text => (
        <MessageIconActions
          text={text}
          clock="start"
          className={css.actions}
          t={t}
        />
      )}
    />
  )
}

/**
 * Render one local transcript or steering submission echo with the same
 * visual language and surface marker as the Host occurrence that replaces
 * it: draft text plus object-URL previews, visible from the submit click
 * until the durable `user/message` or steering occurrence renders.
 * @param props - the session snapshot's pending submission and render seats.
 * @returns the echoed user bubble.
 */
export function PendingSubmissionBubble({ submission, extendedTranscript, renderMessageImages, t }: {
  submission: PendingSubmission
  /** Whether the reader chose the Extended transcript, which shows the send time. */
  extendedTranscript: boolean
  renderMessageImages: ChatNodeOwnerProps['renderMessageImages']
  t: ChatViewSlotProps['t']
}): ReactNode {
  const content = useMemo(
    () => (submission.text === '' ? [] : [{ type: 'text', text: submission.text }]),
    [submission.text],
  )
  const previewImages = useMemo<readonly MessageImageSource[]>(
    () => submission.images.map(previewImage),
    [submission.images],
  )
  const previewFiles = useMemo<readonly MessageFileSource[]>(
    () => submission.files.map(file => ({ preview: file })),
    [submission.files],
  )
  const arrivalAge = useArrivalAge(submission.time)
  return (
    <UserStyleBubble
      content={content}
      previewImages={previewImages}
      previewFiles={previewFiles}
      renderMessageImages={renderMessageImages}
      pending={submission.placement === 'steering'}
      echo
      arrivalAge={arrivalAge}
      queued={submission.placement === 'queued'}
      t={t}
      actions={text => submission.placement === 'queued'
        ? <div className={css.queuedActions}><span className={css.queuedLabel}>{t('message.queued')}</span></div>
        : (
          <MessageIconActions
            text={text}
            time={extendedTranscript ? submission.time : undefined}
            clock="start"
            className={css.actions}
            t={t}
          />
        )}
    />
  )
}

/** One queue action button; the queued row's own tooltip-wrapped icon control. */
function QueuedAction({ label, disabled = false, busy, onClick, children }: {
  label: string
  disabled?: boolean
  /** A queue request is in flight: the button keeps its look and drops presses. */
  busy: boolean
  onClick: () => void
  children: ReactNode
}): ReactNode {
  return (
    <Tooltip label={label} side="bottom">
      <button type="button" className={css.queuedAction} aria-label={label} disabled={disabled} aria-busy={busy || undefined} onClick={() => { if (!busy) onClick() }}>
        {children}
      </button>
    </Tooltip>
  )
}

/**
 * Render one Host-queued message in the transcript, after the running turn it
 * waits for: the user bubble marked "Queued", with inline edit, remove, and
 * send-now (steer into the running turn). A prompt account sync submits a
 * second time is marked "Sent again" instead, with the reason in its tooltip.
 * The row leaves when the admitted message is logged, or when the Host removes
 * or steers it.
 * @param props - the Host queue row, whether the queue accepts mutations, and the queue actions.
 * @returns the queued user bubble.
 */
export function QueuedMessageBubble({ row, sentAt, running, mutable, updateQueue, notifyError, renderMessageImages, t }: {
  row: SessionSnapshot['queue'][number]
  /** Send time of the local echo this row replaces, when one is still pending. */
  sentAt?: number | undefined
  /** Steering needs a running turn to join. */
  running: boolean
  /** Subagent sessions render their queue read-only. */
  mutable: boolean
  updateQueue: ChatViewInjected['updateQueue']
  notifyError: ChatViewInjected['notifyError']
  renderMessageImages: ChatNodeOwnerProps['renderMessageImages']
  t: ChatViewSlotProps['t']
}): ReactNode {
  const [editing, setEditing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const arrivalAge = useArrivalAge(sentAt)
  // Another member's queued message waits under its name; only its sender changes it.
  const sender = useMemo(() => otherSender(row, readerAccount()), [row])
  const blocked = useSenderBlocked(sender)
  const changeable = mutable && sender === undefined
  const apply = async (action: Parameters<ChatViewInjected['updateQueue']>[1], failure: string): Promise<boolean> => {
    setBusy(true)
    try {
      await updateQueue(row.id, action)
      return true
    } catch {
      notifyError(failure)
      return false
    } finally {
      setBusy(false)
    }
  }
  const save = async (): Promise<void> => {
    if (busy || editing === null || editing.trim() === '') return
    if (await apply({ kind: 'edit', content: [{ type: 'text', text: editing }] }, t('message.queued.editFailed'))) setEditing(null)
  }
  const editor = editing === null ? undefined : (
    <textarea
      autoFocus
      className={css.queuedEditor}
      aria-label={t('message.queued.edit')}
      value={editing}
      rows={Math.min(8, editing.split('\n').length)}
      onChange={(event) => { setEditing(event.currentTarget.value) }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { setEditing(null); return }
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault()
          void save()
        }
      }}
    />
  )
  if (blocked) return null
  return (
    <UserStyleBubble
      content={row.content}
      renderMessageImages={renderMessageImages}
      arrivalAge={arrivalAge}
      queued
      body={editor}
      sender={sender}
      t={t}
      actions={() => (
        <div className={css.queuedActions}>
          {row.resent === true
            ? (
              <Tooltip label={t('message.queued.resentHint')} side="bottom">
                <span className={css.queuedLabel}>{t('message.queued.resent')}</span>
              </Tooltip>
            )
            : <span className={css.queuedLabel}>{t('message.queued')}</span>}
          {changeable && (editing !== null
            ? <>
              <QueuedAction label={t('message.queued.save')} disabled={editing.trim() === ''} busy={busy} onClick={() => { void save() }}>
                <IconCheckOutline16 />
              </QueuedAction>
              <QueuedAction label={t('message.queued.cancelEdit')} busy={busy} onClick={() => { setEditing(null) }}>
                <IconCloseOutline16 />
              </QueuedAction>
            </>
            : <>
              <QueuedAction
                label={t(row.text === null ? 'message.queued.editUnsupported' : 'message.queued.edit')}
                disabled={row.text === null}
                busy={busy}
                onClick={() => { if (row.text !== null) setEditing(row.text) }}
              >
                <IconEditOutline16 />
              </QueuedAction>
              <QueuedAction
                label={t('message.queued.remove')}
                busy={busy}
                onClick={() => { void apply({ kind: 'remove' }, t('message.queued.removeFailed')) }}
              >
                <IconTrashOutline16 />
              </QueuedAction>
              {running && <QueuedAction
                label={t('message.queued.sendNow')}
                busy={busy}
                onClick={() => { void apply({ kind: 'steer' }, t('message.queued.sendNowFailed')) }}
              >
                <IconSendOutline14 />
              </QueuedAction>}
            </>)}
        </div>
      )}
    />
  )
}

/**
 * Conversation-wide text field that takes a sent prompt's bubble place while
 * its inline editor is open: it opens at the bubble's height and grows with
 * its lines up to the CSS max-height, then scrolls. Enter sends, Shift+Enter
 * breaks the line, and Escape cancels.
 */
function MessageEditorInput({ value, minHeight, busy, onChange, onCancel, onSend, t }: {
  value: string
  /** Rendered height of the bubble it replaces; undefined for a prompt without text. */
  minHeight: number | undefined
  busy: boolean
  onChange: (value: string) => void
  onCancel: () => void
  onSend: () => void
  t: ChatViewSlotProps['t']
}): ReactNode {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const input = ref.current
    if (input === null) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }, [])
  useLayoutEffect(() => {
    const input = ref.current
    if (input === null) return
    input.style.height = 'auto'
    input.style.height = `${input.scrollHeight}px`
  }, [value])
  return (
    <textarea
      ref={ref}
      className={`${css.bubble} ${css.messageEditorInput} no-scrollbar`}
      style={minHeight === undefined ? undefined : { minHeight }}
      aria-label={t('message.edit')}
      value={value}
      disabled={busy}
      rows={1}
      onChange={(event) => { onChange(event.currentTarget.value) }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { onCancel(); return }
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault()
          onSend()
        }
      }}
    />
  )
}

/**
 * User and admitted-steering keyed Chat renderer. Both offer inline editing: the bubble becomes a text field and its icon row becomes
 * confirm / cancel, where confirm stays unavailable until the text differs
 * from the prompt and holds non-whitespace text.
 */
export const UserMessageNodeView = memo(function UserMessageNodeView({
  node, submission, renderMessageImages, useSession, t, extendedTranscript, editMessage, removeMessage, deleteOwnMessage, renderUserActions,
}: ChatNodeViewProps<'user' | 'steering'>) {
  const data = node.data
  const rpcId = sourceRpcId(data.source)
  const echo = useSession(state => rpcId === undefined
    ? undefined
    : state.pendingSubmissions.find(submission => submission.requestId === rpcId))
  // Latched at mount: the echo retires a frame after this row appears, and
  // the fade must survive its disappearance.
  const arrivalAge = useArrivalAge(submission?.time ?? echo?.time)
  const previewImages = useMemo<readonly MessageImageSource[] | undefined>(
    () => submission?.images.map(previewImage),
    [submission?.images],
  )
  const previewFiles = useMemo<readonly MessageFileSource[] | undefined>(
    () => submission?.files.map(file => ({ preview: file })),
    [submission?.files],
  )
  const bubbleRef = useRef<HTMLDivElement>(null)
  const [editing, setEditing] = useState<{ draft: string; minHeight: number | undefined } | null>(null)
  const [busy, setBusy] = useState(false)
  const original = useMemo(() => contentParts(data.content).text, [data.content])
  const sender = useMemo(() => otherSender(data.source, readerAccount()), [data.source])
  const blocked = useSenderBlocked(sender)
  // Only its sender edits a message.
  const edit = submission === undefined && sender === undefined ? editMessage : undefined
  // The owner and admins remove other people's messages; an author deletes their own message to the other members.
  const ownGroup = sender === undefined && 'group' in data && data.group
  const remove = submission === undefined ? (sender !== undefined ? removeMessage : ownGroup ? deleteOwnMessage : undefined) : undefined
  const unchanged = editing === null || editing.draft.trim() === '' || editing.draft === original
  const cancel = (): void => { setEditing(null) }
  const send = async (): Promise<void> => {
    if (edit === undefined || editing === null || busy || unchanged) return
    setBusy(true)
    try {
      // An accepted edit rewinds this prompt out of the transcript, which unmounts the row.
      await edit(SessionSeq(data.seq), editing.draft)
    } catch {
      // The session face mirrors the refusal into the composer's error line; the editor stays open for another try.
      setBusy(false)
    }
  }
  if (blocked) return null
  return (
    <UserStyleBubble
      content={data.content}
      {...previewImages === undefined ? {} : { previewImages }}
      {...previewFiles === undefined ? {} : { previewFiles }}
      echo={submission !== undefined}
      renderMessageImages={renderMessageImages}
      turn={node.location.kind === 'turn' || node.location.kind === 'step' ? node.location.turn.turn : undefined}
      arrivalAge={arrivalAge}
      bubbleRef={bubbleRef}
      sender={sender}
      {...data.referenceLabels === undefined ? {} : { referenceLabels: data.referenceLabels }}
      {...data.skillNames === undefined ? {} : { skillNames: data.skillNames }}
      editor={editing !== null}
      body={editing === null ? undefined : (
        <MessageEditorInput
          value={editing.draft}
          minHeight={editing.minHeight}
          busy={busy}
          onChange={(draft) => { setEditing({ ...editing, draft }) }}
          onCancel={cancel}
          onSend={() => { void send() }}
          t={t}
        />
      )}
      t={t}
      actions={text => editing !== null
        ? (
          <EditIconActions
            onCancel={cancel}
            onConfirm={() => { void send() }}
            confirmUnavailable={unchanged}
            busy={busy}
            className={css.actions}
            t={t}
          />
        )
        : (
          <MessageIconActions
            text={text}
            time={extendedTranscript ? data.time : undefined}
            clock="start"
            onEdit={edit === undefined ? undefined : () => {
              setEditing({ draft: original, minHeight: bubbleRef.current?.getBoundingClientRect().height })
            }}
            onRemove={remove === undefined ? undefined : () => {
              // The removal hides the row for every member; a refusal leaves it in place.
              remove(SessionSeq(data.seq)).catch(() => undefined)
            }}
            beforeCopy={submission === undefined ? renderUserActions?.({
              seq: data.seq, text: original, ...sender === undefined ? {} : { sender: { account: sender.account, name: sender.name } },
            }) : undefined}
            className={css.actions}
            t={t}
          />
        )}
    />
  )
})

/** Injected-context keyed Chat renderer. */
export const ContextMessageNodeView = memo(function ContextMessageNodeView({ node, t }: ChatNodeViewProps<'context'>) {
  const data = node.data
  return (
    <ContextInjectionRow
      content={data.content}
      source={data.source}
      provenance={data.provenance}
      form={data.form}
      t={t}
    />
  )
})

/** Automatic compaction keyed Chat renderer. */
export const CompactionNodeView = memo(function CompactionNodeView({ node, t }: ChatNodeViewProps<'compaction'>) {
  return <CompactionItem node={node.data} t={t} />
})

/** Correlated retry-chain keyed Chat renderer. */
export const RetryNodeView = memo(function RetryNodeView({ node, t }: ChatNodeViewProps<'model-retry'>) {
  const data = node.data
  return <ModelRetryItem node={data.current} active={data.current.retryState === 'scheduled'} t={t} />
})

/** Terminal turn-error keyed Chat renderer. */
export const TurnErrorNodeView = memo(function TurnErrorNodeView({
  node, retryTurn, openPlans, useChat, t,
}: ChatNodeViewProps<'turn-error'>) {
  const turn = node.data.turn
  const latest = useChat(snapshot => snapshot.timeline.turnOrder.at(-1) === turn)
  const key = failureKey(node.data, node.key)
  const [dismissed, setDismissed] = useState(() => dismissedFailures.has(key))
  // Only the latest turn's failure is still actionable; earlier ones were answered by later turns.
  if (!latest || dismissed) return null
  const close = (): void => {
    dismissedFailures.add(key)
    setDismissed(true)
  }
  return (
    <TurnErrorDialog
      node={node.data}
      retryTurn={retryTurn}
      openPlans={openPlans}
      onClose={close}
      t={t}
    />
  )
})

/** Max-tokens turn-end notice keyed Chat renderer. */
export const TurnMaxTokensNodeView = memo(function TurnMaxTokensNodeView({ t }: ChatNodeViewProps<'turn-max-tokens'>) {
  return <TurnMaxTokensItem t={t} />
})

/** Explicit unknown-surface keyed Chat renderer. */
export const UnknownNodeView = memo(function UnknownNodeView({ node, t }: ChatNodeViewProps<'unknown'>) {
  const data = node.data
  return (
    <div className={css.contextRow}>
      <JsonBlock
        label={t('message.unknownSurface', { type: data.type })}
        payload={data.data}
        truncatedLabel={total => t('json.truncated', { total })}
      />
    </div>
  )
})
