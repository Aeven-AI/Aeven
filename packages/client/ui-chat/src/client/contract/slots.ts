/** Chat-owned Slot declarations and composed component props. */
import type { ReactNode } from 'react'
import type { ImageAttachmentRef } from '@aeven/attachment'
import type { MessageId } from '@aeven/llm/brand'
import type { PendingSubmission, SessionFace } from '@aeven/api-session-controller/client'
import type { SessionId, SessionSeq } from '@aeven/session/types'
import type {
  CommandNode, CompactionSummaryNode, ConversationEventNavigation, ConversationLocationDataStore,
  ConversationTurnDataMap, MessageImageLoader, MessageImagesOwnerProps, RenderMessageImages,
  ToolCallBlock, TurnLocation,
} from '@aeven/client-ui-conversation/client'
import type {
  InjectFace, KeyedSnapshotSelectorHook, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore,
  SlotHookFactory, SnapshotSelectorHook,
} from '@aeven/client-ui-slots'
import type { ObservableSnapshot, SnapshotStore } from '@aeven/client-store'
import type { MarkdownFileLinks, MarkdownFileMentions } from '@aeven/client-ui-primitives'
import type {} from '@aeven/client-ui-layout/client'
import type { createChatStore } from '../stores.ts'
import type { ToolCallId, SelectionTarget } from './store.ts'
import type { ChatConversationViewNode, ChatNode, ChatNodeKind } from './chat-nodes.ts'
import type {
  ChatNodeProcessSource, ChatNodeSource, ChatSnapshot, ChatTurnProcessPresentation,
} from './snapshot.ts'
import type { TurnProcessSpec } from './turn-process.ts'
import type { TranscriptViewMode } from '../../chat-settings.ts'

/** Selector hook over the current Conversation binding's Chat target. */
export type UseChat = SnapshotSelectorHook<ChatSnapshot>

/** Per-key selector hook over one Chat Node. */
export type UseChatNode = KeyedSnapshotSelectorHook<ChatConversationViewNode | undefined>

/** Per-key selector hook over one Chat Node's Turn-process presentation. */
export type UseChatNodeProcess = KeyedSnapshotSelectorHook<ChatTurnProcessPresentation | undefined>

/**
 * Open a workspace path on the Host's desktop; a refusal opens the chat view's file-open dialog.
 * @param path - the path as written, relative to the Session workspace or absolute.
 * @param onMissing - runs instead of the dialog when nothing exists at the path on this Host, such as a download of
 * the file's stored copy.
 */
export type OpenWorkspaceFile = (path: string, onMissing?: () => void) => void

/** Owner currency of the completed-Turn extension chain. */
export interface TurnTailOwnerProps {
  turn: TurnLocation
  seq: number
  /** Session workspace root, when the session list row carries one; tails display paths relative to it. */
  cwd?: string | undefined
  openFile: OpenWorkspaceFile
  /** The conversation's image renderer, which draws an image the Turn produced the way a generated image is drawn. */
  renderImages?: RenderMessageImages | undefined
  /** Attachment ids of the images the Turn's replies show in their own text, which a tail leaves out. */
  shownImages?: ReadonlySet<string> | undefined
}

/** Owner currency of prose file links, which any Assistant step of a Session may carry. */
export type FileLinkOwnerProps = Pick<TurnTailOwnerProps, 'cwd' | 'openFile'> & {
  /**
   * The Turn holding the step, whose produced files a link may name: their stored copies open where the page cannot
   * reach the Host's folders, such as a conversation another device ran. Absent for a step outside any Turn.
   */
  turn?: TurnLocation | undefined
}

/** Owner currency of finalized-assistant actions. */
export interface AssistantActionOwnerProps {
  messageId: MessageId
  /** The reply's text, as its copy action writes it. */
  text: string
}

/** Durable user prompt identity and its typed text, as `conversation.chat.user-actions` entries receive them. */
export interface UserActionOwnerProps {
  /** Session sequence of the prompt's event. */
  seq: number
  /** The prompt's typed text without its attachments; empty for a prompt with no prose. */
  text: string
  /** Who wrote it when that is another member of a shared project; absent on the reader's own message. */
  sender?: { readonly account: string; readonly name: string | undefined } | undefined
}

/** Optional prose file-mention provider consumed by Chat. */
export interface ChatFileMentions {
  /**
   * Resolve prose links for one closing Turn.
   * @param owner - closing-Turn identity and file opener.
   * @param sessionId - the Session the Turn belongs to, which names the stored copies a link may open.
   * @returns link resolver when available.
   */
  forClosing(owner: TurnTailOwnerProps, sessionId: SessionId): MarkdownFileMentions | undefined
  /**
   * Resolve prose links whose destination is a local path, for any Assistant step of one Session.
   * @param owner - the Session workspace root and file opener.
   * @param sessionId - the Session whose workspace and stored copies a link may open.
   * @returns link resolver.
   */
  forLinks(owner: FileLinkOwnerProps, sessionId: SessionId): MarkdownFileLinks
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Optional prose file-mention provider. */
    chatFileMentions: ChatFileMentions
  }
}

/** Hook constrained to business data published on the current Chat Node's Turn. */
export type UseChatNodeTurnData = <Key extends Extract<keyof ConversationTurnDataMap, string>>(
  key: Key,
) => Readonly<ConversationTurnDataMap[Key]> | undefined

/** Slot-level Hook factory for keyed Chat renderers. */
export interface ChatNodeTurnDataInjected {
  hooks: { turnData: SlotHookFactory<'conversation.chat.node', UseChatNodeTurnData> }
}

/** Stable owner currency delivered to a keyed Chat renderer. */
export interface ChatNodeOwnerProps {
  /** Local transcript submission retained by the same row until durable admission. */
  submission?: PendingSubmission | undefined
  selectedCallId?: ToolCallId | undefined
  cwd?: string | undefined
  openFile: OpenWorkspaceFile
  forkAt: (seq: number) => void
  /**
   * Replace a user prompt's text; the Host discards the prompt (with its turn
   * when it opened one) and everything after, then runs the edit. Omitted
   * where the transcript is read-only.
   */
  editMessage?: ChatViewInjected['editMessage'] | undefined
  /**
   * Remove another person's message from a shared project's chat. Omitted unless the reader is the project's owner or
   * an admin.
   */
  removeMessage?: ChatViewInjected['removeMessage'] | undefined
  /**
   * Delete the reader's own message that was written to the other members of a shared project's chat without calling
   * Æven. Omitted where the reader may not write.
   */
  deleteOwnMessage?: ChatViewInjected['removeMessage'] | undefined
  /** Continue after the latest turn failed, keeping its work. Omitted where the transcript is read-only. */
  retryTurn?: ChatViewInjected['retryTurn'] | undefined
  /** Open the account's plan picker, the remedy a `QUOTA` turn failure names. Omitted where no picker exists. */
  openPlans?: ChatViewInjected['openPlans'] | undefined
  renderMessageImages: RenderMessageImages
  /**
   * Render the plugin actions seated before a user prompt's copy action
   * (`conversation.chat.user-actions`, declared by the Chat view). Omitted
   * where no actions are seated.
   * @param owner - the prompt's sequence and typed text.
   * @returns the actions.
   */
  renderUserActions?: ((owner: UserActionOwnerProps) => ReactNode) | undefined
  /**
   * The displayable URL of one stored image when it can be named without
   * waiting; undefined while it is not.
   */
  storedImageUrl?: ((attachment: ImageAttachmentRef) => string | undefined) | undefined
  /** Generated image calls and artifacts owned by this Turn. */
  generatedImages?: import('./generated-images.ts').GeneratedImages | undefined
  fileMentions: (owner: TurnTailOwnerProps) => MarkdownFileMentions | undefined
  /** Resolver for prose links to local paths; undefined renders such links as text. */
  fileLinks: (owner: FileLinkOwnerProps) => MarkdownFileLinks | undefined
  /** Keep the transcript on its live tail after streamed Markdown renders. */
  scrollDown?: (() => void) | undefined
  /** A transcript block took the viewport, or gave it back. */
  onFullscreenChange?: ((fullscreen: boolean) => void) | undefined
  /**
   * Whether the reader chose the Extended transcript, which shows every process
   * row together with each message's clock and each Turn's timing and usage
   * chrome. The Normal transcript renders none of that chrome.
   */
  extendedTranscript: boolean
  /** Turn-process state when this Node belongs to a projected Turn. */
  turnProcess?: TurnProcessOwnerProps | undefined
}

/** Shared presentation state for one Turn-process answer generation. */
export interface TurnProcessOwnerProps {
  readonly spec: TurnProcessSpec
  readonly foldable: boolean
  /**
   * Whether the reader can open the disclosure. An open Turn is always
   * openable: its process rows and its streamed reasoning wait behind the
   * control. A closed Turn is openable when it holds process rows or its Answer
   * Step's reasoning.
   */
  readonly openable: boolean
  /**
   * Whether the projection has placed process content — rows, or the Answer
   * Step's reasoning — behind the control. An open Turn with none is still
   * waiting for its first streamed row.
   */
  readonly holdsProcess: boolean
  readonly open: boolean
  setOpen(open: boolean): void
}

/** Full props of one keyed Chat renderer. */
export type ChatNodeViewProps<Kind extends ChatNodeKind = ChatNodeKind> =
  PropsRuntime<'conversation.chat.node', Kind> & PropsLocale<'chat'>

/** Tool block rendered in the details panel. */
export interface DetailsToolOwnerProps {
  block: ToolCallBlock
  cwd?: string | undefined
}

/** Command-row owner share. */
export interface CommandRowOwnerProps {
  node: CommandNode
  compaction?: CompactionSummaryNode
}

/** Full props of a registered command row. */
export type CommandRowProps = PropsRuntime<'conversation.chat.commandview'>

/** Shared Chat store handle. */
export type ChatStore = ReturnType<typeof createChatStore>

/** In-memory reader position resilient to transcript reflow. */
export interface ChatScrollPosition {
  readonly anchorKey: string
  readonly anchorTop: number
  readonly scrollTop: number
}

/** Business callbacks injected into the Chat view. */
export interface ChatViewInjected {
  hooks: {
    /** Persisted completed-Turn transcript presentation. */
    transcriptView: SnapshotStore<TranscriptViewMode>
    /** Persisted word fade-in preference for streamed text. */
    textAnimationPreference: SnapshotStore<boolean>
    /** Pending exact-event destination selected outside the Conversation view. */
    eventNavigation: ObservableSnapshot<ConversationEventNavigation | null>
    /** The names of a shared project's chat members, whose `@` mentions its messages show; empty for other chats. */
    memberNames: ObservableSnapshot<readonly string[]>
  }
  keyedHooks: {
    /** Resolve the stable source for one Chat Node key. */
    chatNode: (key: string) => ChatNodeSource
    /** Resolve the stable Turn-process source for one Chat Node key. */
    chatNodeProcess: (key: string) => ChatNodeProcessSource
  }
  openDetails: (target: SelectionTarget) => void
  /**
   * Open a workspace path on the Host's desktop.
   * @param path - the path as written, relative to the Session workspace or absolute.
   * @returns after the Host's opener accepted the path; rejects with a `MissingFileError` when nothing exists there.
   */
  openFile: (path: string) => Promise<void>
  loadOlder: () => void
  /** Extend a window detached by a jump forward by one page. */
  loadNewer: () => void
  /** Reattach a detached window to the live tail. */
  returnToLive: () => void
  /** Jump loader: page history back through seq; resolves when the window covers it. */
  loadThrough: (seq: SessionSeq) => Promise<void>
  /**
   * Reveal one durable event, paging history to it when needed. The rail's
   * jump: the request is superseded by a later one rather than queued.
   */
  navigateToEvent: (seq: SessionSeq, options?: { readonly highlight?: boolean }) => void
  /** Acknowledge the current exact-event navigation after landing or fallback. */
  completeEventNavigation: (requestId: number) => void
  loadImage: MessageImageLoader
  chatScroll: {
    save: (position: ChatScrollPosition | null) => void
    read: () => ChatScrollPosition | null
  }
  forkAt: (seq: number) => void
  fileMentions: (owner: TurnTailOwnerProps) => MarkdownFileMentions | undefined
  /** Resolver for prose links to local paths; undefined renders such links as text. */
  fileLinks: (owner: FileLinkOwnerProps) => MarkdownFileLinks | undefined
  /**
   * A transcript block took the viewport, or gave it back. The block covers
   * the viewport on its own; only the shell knows the chrome that has to yield
   * its stacking order for as long as the block is up.
   */
  onFullscreenChange: (fullscreen: boolean) => void
  /**
   * Edit, remove, or steer one Host-queued message.
   * @param itemId - the queue row's id.
   * @param action - the mutation the Host applies.
   * @returns settlement; rejects when the Host refuses the mutation.
   */
  updateQueue: (itemId: MessageId, action: Parameters<SessionFace['updateQueue']>[1]) => Promise<void>
  /**
   * Replace one user prompt's text and run it in place of the prompt (with
   * its turn when it opened one) and everything after.
   * @param seq - event seq of the user-authored `user/message`.
   * @param text - replacement text; the prompt's attachments are kept.
   * @returns settlement; rejects when the Host refuses the edit.
   */
  editMessage: (seq: SessionSeq, text: string) => Promise<void>
  /**
   * Remove another person's message from a shared project's chat; it leaves every member's transcript.
   * @param seq - event seq of the person's `user/message`.
   * @returns settlement; rejects when the Host refuses the removal.
   */
  removeMessage: (seq: SessionSeq) => Promise<void>
  /**
   * Ask what the reader may do with the Session; the answer also lands in the Session snapshot's `access`, which the
   * view follows. `manage` offers removing other people's messages, `write` editing and deleting the reader's own.
   * @returns the reader's access.
   */
  readAccess: () => Promise<'write' | 'manage'>
  /**
   * Continue the Session after its latest turn failed; the Host keeps the
   * failed turn's transcript and work and starts the next turn on top of it.
   * @returns settlement; rejects when the Host refuses the retry.
   */
  retryTurn: () => Promise<void>
  /** Open the account's plan picker in Settings; omitted where the composition has none. */
  openPlans?: () => void
  /**
   * Show one failed queue action on the composer's notice line.
   * @param text - localized failure text.
   */
  notifyError: (text: string) => void
}

/** Full Chat view props. */
export type ChatViewSlotProps =
  PropsRuntime<'conversation.view'>
  & PropsRenderSlots<'conversation.chat.node' | 'conversation.message.images' | 'conversation.chat.user-actions'>
  & PropsStore<ChatStore>
  & InjectFace<ChatViewInjected>
  & PropsLocale<'chat'>

/** Full props of the durable-message image renderer. */
export type MessageImagesProps = PropsRuntime<'conversation.message.images'> & PropsLocale<'conversation'>

/** Details-panel callbacks. */
export interface DetailsInjected {
  closeDetails: () => void
}

/** Full details-panel props. */
export type DetailsSlotProps =
  PropsRuntime<'details'>
  & PropsRenderSlots<'conversation.details.tool'>
  & PropsStore<ChatStore>
  & InjectFace<DetailsInjected>
  & PropsLocale<'chat'>

declare module '@aeven/client-ui-slots' {
  interface SessionStandardProps {
    /** Selector hook over the current Conversation binding's Chat target. */
    useChat: UseChat
  }

  interface LocaleNamespaceMap {
    /** Chat target, transcript node, statistics, and details copy. */
    chat: import('../locale.ts').ChatKey
  }

  interface SlotMap {
    /**
     * Final Chat node renderer, keyed by `ChatNodeKind`. The component receives
     * the typed node, shared Chat actions, and Turn-data hook. Reusing a key
     * replaces that node renderer; a kind with no occupant renders no row.
     */
    'conversation.chat.node': {
      kind: 'keyed'
      scope: 'session'
      owner: ChatNodeOwnerProps
      keyProps: { [Kind in ChatNodeKind]: { node: ChatNode<Kind> } }
      hookContext: ConversationLocationDataStore<ConversationTurnDataMap> | undefined
      inject: ChatNodeTurnDataInjected
    }
    /**
     * Renderer for one consecutive group of durable message images. The owner
     * supplies image references, an authorized loader, and alignment. A
     * registration replaces the shipped gallery; without one, images are omitted.
     */
    'conversation.message.images': { kind: 'single'; scope: 'session'; owner: MessageImagesOwnerProps }
    /**
     * Command row keyed by the command name. The component receives the folded
     * command lifecycle and linked compaction when present. Reusing a key
     * replaces that command renderer; an unoccupied key uses the generic card.
     */
    'conversation.chat.commandview': { kind: 'keyed'; scope: 'session'; owner: CommandRowOwnerProps }
    /**
     * Selector-routed extension before a completed Turn's action row. The
     * component receives the Turn, closing sequence, and file opener. The first
     * selector that accepts the owner renders; an all-declined chain is empty.
     */
    'conversation.chat.turnTail': { kind: 'chain'; scope: 'session'; owner: TurnTailOwnerProps }
    /**
     * Ordered actions for one finalized assistant message. Each entry receives
     * the durable message id; a fresh `id` adds an action and reusing one replaces
     * that entry. With no entries, the standard action row remains unchanged.
     */
    'conversation.chat.assistant-actions': { kind: 'list'; scope: 'session'; owner: AssistantActionOwnerProps }
    /**
     * Ordered actions for one durable user prompt, including one admitted
     * while a turn ran, placed immediately before its copy action. Each entry receives the prompt's sequence and typed text; a
     * fresh `id` adds an action and reusing one replaces that entry. With no
     * entries, the prompt's action row is unchanged.
     */
    'conversation.chat.user-actions': { kind: 'list'; scope: 'session'; owner: UserActionOwnerProps }
    /**
     * Whole details-panel body for the selected Tool call. The component receives
     * the running or settled block and optional workspace root. A registration
     * replaces the shipped Tool details renderer; absence uses the raw fallback.
     */
    'conversation.details.tool': { kind: 'single'; scope: 'session'; owner: DetailsToolOwnerProps }
  }
}
