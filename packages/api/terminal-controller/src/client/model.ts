/** React-free browser terminal state and reconnecting Remote-stream ownership. */
import { randomUUID } from '@aeven/util-crypto'
import { createSnapshotStore, type SnapshotStore } from '@aeven/client-store'
import { RemoteStreamCarrierError, type ClientRemote, type RemoteStream } from '@aeven/api-gateway/client'
import { RemoteError, remoteErrorOf, type RemoteResult } from '@aeven/typert-protocol'
import type {} from '@aeven/api-terminal-controller/remote'
import type { SessionId } from '@aeven/session/types'
import type {
  TerminalAttachmentId, TerminalEnvironment, TerminalFrame,
  TerminalShell, WebTerminalId, WebTerminalInfo,
} from '../types.ts'

/** The generated terminal namespace's browser-facing operations. */
export type TerminalRemote = ClientRemote['terminal']

/** Product error identifiers translated by the terminal UI. */
export type TerminalViewIssue = 'missingTerminal' | 'inputFull' | 'attachmentEnded' | 'invalidOutput' | 'terminalLimit'
  | 'noLocalFolder' | 'runsElsewhere'

declare module '@aeven/typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Client terminal failure preserved through the Remote stream supervisor. */
    'terminal/view': { readonly issue: TerminalViewIssue }
  }
}

class TerminalViewError extends RemoteError<'terminal/view'> {
  constructor(issue: TerminalViewIssue, message: string = issue) { super('terminal/view', message, { issue }) }
}

/** One screen write awaiting the DOM emulator's callback. */
export interface TerminalRenderFrame {
  readonly revision: number
  readonly frame: Extract<TerminalFrame, { type: 'snapshot' | 'output' }>
}

/** Observable state of one sidebar occurrence. */
export interface TerminalViewState {
  readonly phase: 'idle' | 'loading' | 'creating' | 'connecting' | 'connected' | 'disconnected' | 'closing' | 'closed' | 'failed'
  readonly environment?: TerminalEnvironment | undefined
  /** Verified shells of this Session's execution environment, offered when this occurrence starts one. */
  readonly shells?: readonly TerminalShell[] | undefined
  /** Whether this occurrence has no shell yet and waits for one of {@link shells} to be picked. */
  readonly choosingShell?: boolean | undefined
  readonly title?: string | undefined
  readonly info?: WebTerminalInfo | undefined
  readonly writable: boolean
  readonly render?: TerminalRenderFrame | undefined
  readonly error?: string | undefined
  readonly issue?: TerminalViewIssue | undefined
}

/** A view survives DOM unmount; its process only ends on explicit close. */
export class TerminalView {
  /** Observable controls, process metadata and the next screen update awaiting acknowledgement. */
  readonly state: SnapshotStore<TerminalViewState> = createSnapshotStore<TerminalViewState>({ phase: 'idle', writable: false })
  private readonly lifetime = new AbortController()
  private stream: RemoteStream<TerminalFrame> | undefined
  private mounted = false
  private attachmentId: TerminalAttachmentId | undefined
  private pendingRender: { revision: number; resolve: () => void } | undefined
  private revision = 0
  private creation: Promise<void> | undefined
  private loading: Promise<void> | undefined
  private closing: Promise<void> | undefined
  private writes: Promise<void> = Promise.resolve()
  private queuedInput = 0
  /** Input at the end of the queue that has yet to leave; what is typed meanwhile joins it. */
  private unsent: { readonly attachmentId: TerminalAttachmentId; data: string; bytes: number } | undefined
  private readonly detaching = new Set<Promise<void>>()

  /**
   * @param sessionId - Session owning the terminal.
   * @param remote - typed terminal Remote operations.
   * @param gateway - reconnecting stream factory.
   * @param id - Host terminal identity, reused when recovering an item from its Session list.
   * @param createWhenMissing - allow allocation only for a new tab, never a listed terminal.
   * @param shellPath - explicit shell chosen at the guide; omission uses the remembered available shell.
   * @param retain - window hold acknowledgement required before output attachment.
   */
  constructor(
    private readonly sessionId: SessionId,
    private readonly remote: TerminalRemote,
    private readonly gateway: Pick<ClientRemote, '$stream'>,
    readonly id: WebTerminalId,
    private readonly createWhenMissing = true,
    private readonly shellPath?: string,
    private readonly retain?: (signal: AbortSignal) => Promise<void>,
  ) {}

  /**
   * Attach the DOM lifetime, starting the chosen shell or reconnecting the saved process.
   * @returns a detach callback that leaves the terminal process alive.
   */
  mount(): () => void {
    this.mounted = true
    if (this.state.getSnapshot().info === undefined) void this.refresh()
    else this.connect()
    return () => {
      this.mounted = false
      this.detach()
    }
  }

  /**
   * Start or recover this tab, deduplicating mounts and retries during allocation.
   * Only a new tab may allocate a shell; listed terminals cannot be silently replaced.
   * Every started shell passes the launch guide: a tab that must allocate stops at
   * `choosingShell` for the reader's pick, which {@link TerminalView.chooseShell} starts.
   * A restored tab whose terminal the Host no longer lists stops at the same guide; where
   * the Host lists no shell it fails with `missingTerminal`.
   * @returns after environment lookup and creation, recovery, or the shell choice settle.
   */
  refresh(): Promise<void> {
    if (this.creation !== undefined) return this.creation
    if (this.loading !== undefined) return this.loading
    if (this.closing !== undefined || this.lifetime.signal.aborted) return Promise.resolve()
    // A reattached view already holds its terminal, and a new one asks before
    // starting a shell; a listed terminal keeps its own process either way.
    const choosing = this.createWhenMissing && this.shellPath === undefined && this.state.getSnapshot().info === undefined
    this.patch({ phase: 'loading', error: undefined, issue: undefined, choosingShell: choosing })
    this.loading = (async () => {
      const [environment, available, shells] = await Promise.all([
        this.remote.environment(this.sessionId, this.lifetime.signal), this.remote.list(this.sessionId), this.launchShells(),
      ])
      if (this.stopped()) return
      this.patch({ environment: valueOf(environment), shells })
      const info = valueOf(available).find(item => item.id === this.id)
      if (info !== undefined) this.adopt(info)
      else if (this.createWhenMissing) {
        // A Host that lists no shell keeps its own default, and states the failure itself.
        if (this.shellPath === undefined && shells.length > 0) { this.patch({ phase: 'idle' }); return }
        await this.create(valueOf(environment), this.shellPath)
      }
      // The Host no longer holds a restored terminal: it restarted, or the shell was closed elsewhere.
      // The tab starts over at the launch guide, as a new one does; no shell starts unasked.
      else if (shells.length > 0) this.patch({ phase: 'idle', choosingShell: true })
      else throw new TerminalViewError('missingTerminal')
    })().catch((error: unknown) => { this.fail(error) }).finally(() => { this.loading = undefined })
    return this.loading
  }

  /**
   * Start this occurrence with the shell the reader picked at the launch guide.
   * @param path - one of the shells published in {@link TerminalViewState.shells}.
   */
  chooseShell(path: string): void {
    const state = this.state.getSnapshot()
    if (state.choosingShell !== true || state.environment === undefined || this.lifetime.signal.aborted) return
    void this.create(state.environment, path)
  }

  /**
   * Read the shells this Session may launch, tolerating a host that cannot list them.
   * @returns verified shells, or an empty list, which leaves the Host's own default in charge.
   */
  private async launchShells(): Promise<TerminalShell[]> {
    let result: RemoteResult<TerminalShell[]>
    try { result = await this.remote.shells(this.sessionId, this.lifetime.signal) }
    catch (_transportFailure) {
      // Listing shells only feeds the choice; reattach and creation must outlive its failure.
      return []
    }
    return result.ok ? result.value : []
  }

  private stopped(): boolean { return this.lifetime.signal.aborted || this.closing !== undefined }

  private async create(environment: TerminalEnvironment, shellPath?: string): Promise<void> {
    this.patch({ phase: 'creating', error: undefined, issue: undefined, choosingShell: false })
    this.creation = (async () => {
      const info = valueOf(await this.remote.create(this.sessionId, {
        id: this.id, ...shellPath === undefined ? {} : { shellPath },
        cols: Math.min(80, environment.maxCols), rows: Math.min(24, environment.maxRows),
      }, this.lifetime.signal))
      if (!this.lifetime.signal.aborted) {
        this.adopt(info)
      }
    })().catch((error: unknown) => { this.fail(error) }).finally(() => { this.creation = undefined })
    await this.creation
  }

  private adopt(info: WebTerminalInfo): void {
    this.patch({ info, title: info.title, choosingShell: false })
    if (this.retain === undefined) { if (this.mounted && this.closing === undefined) this.connect(); return }
    void this.retain(this.lifetime.signal).then(() => {
      if (this.mounted && this.closing === undefined) this.connect()
    }).catch((error: unknown) => { if (!this.stopped()) this.fail(error) })
  }

  /** Reattach with a fresh screen and regain input control. */
  connect(): void {
    const info = this.state.getSnapshot().info
    if (info === undefined || !this.mounted || this.closing !== undefined || this.lifetime.signal.aborted) return
    this.detach()
    const stream = this.gateway.$stream<TerminalFrame>({
      name: 'Browser terminal output',
      open: async function* (this: TerminalView, signal: AbortSignal) {
        await this.retain?.(signal)
        signal.throwIfAborted()
        const attachmentId = randomUUID() as TerminalAttachmentId
        this.attachmentId = attachmentId
        yield* this.remote.follow(this.sessionId, info.id, attachmentId, signal)
      }.bind(this),
      ended: () => new TerminalViewError('attachmentEnded'),
      carrierFailed: () => { if (this.stream === stream) this.patch({ phase: 'disconnected', writable: false }) },
    })
    this.stream = stream
    this.patch({ phase: 'connecting', writable: false, error: undefined, issue: undefined, render: undefined })
    void this.consume(stream)
  }

  /**
   * Release the next stream item after xterm has parsed this frame.
   * @param revision - locally delivered render revision.
   */
  acknowledge(revision: number): void {
    if (this.pendingRender?.revision !== revision) return
    this.pendingRender.resolve()
    this.pendingRender = undefined
  }

  /**
   * Serialize raw input so concurrent RPC requests cannot reorder keystrokes. Keys typed while a request is under way
   * leave together in the next one, so a slow connection delays typing by one round trip and not by one for each key.
   * @param data - input from the terminal emulator.
   */
  write(data: string): void {
    const state = this.state.getSnapshot()
    const attachmentId = this.attachmentId
    if (!state.writable || state.info === undefined || attachmentId === undefined) return
    const bytes = new TextEncoder().encode(data).byteLength
    if (this.queuedInput + bytes > (state.environment?.maxInputBytes ?? 0)) { this.fail(new TerminalViewError('inputFull')); return }
    this.queuedInput += bytes
    if (this.unsent?.attachmentId === attachmentId) {
      this.unsent.data += data
      this.unsent.bytes += bytes
      return
    }
    const id = state.info.id
    const input = { attachmentId, data, bytes }
    this.unsent = input
    this.writes = this.writes.then(async () => {
      if (this.unsent === input) this.unsent = undefined
      if (this.attachmentId !== attachmentId || !this.state.getSnapshot().writable) return
      valueOf(await this.remote.write(this.sessionId, id, attachmentId, input.data))
    }).catch((error: unknown) => {
      if (this.attachmentId === attachmentId) this.fail(error)
    }).finally(() => { this.queuedInput -= input.bytes })
  }

  /**
   * Resize only from the currently writable view.
   * @param cols - measured column count.
   * @param rows - measured row count.
   */
  resize(cols: number, rows: number): void {
    const state = this.state.getSnapshot()
    const attachmentId = this.attachmentId
    if (!state.writable || state.info === undefined || attachmentId === undefined) return
    if (state.info.cols === cols && state.info.rows === rows) return
    const id = state.info.id
    cols = Math.min(cols, state.environment?.maxCols ?? cols)
    rows = Math.min(rows, state.environment?.maxRows ?? rows)
    // Input typed from here on follows the new size.
    this.unsent = undefined
    this.writes = this.writes.then(async () => {
      if (this.attachmentId !== attachmentId || !this.state.getSnapshot().writable) return
      valueOf(await this.remote.resize(this.sessionId, id, attachmentId, cols, rows))
    }).catch((error: unknown) => { if (this.attachmentId === attachmentId) this.fail(error) })
  }

  /**
   * Update the Host terminal's display name.
   * @param title - user-entered terminal title.
   * @returns after the rename settles and its result is reflected in view state.
   */
  async rename(title: string): Promise<void> {
    if (title.trim() === this.state.getSnapshot().title || this.lifetime.signal.aborted) return
    try {
      valueOf(await this.remote.rename(this.sessionId, this.id, title))
      const current = this.state.getSnapshot().info
      this.patch({ ...(current === undefined ? {} : { info: { ...current, title: title.trim() } }), title: title.trim() })
    } catch (error) { this.fail(error) }
  }

  /**
   * Explicitly terminate this view's process independently of its DOM lifetime.
   * @returns after Host process cleanup succeeds; failures remain retryable by the owner.
   */
  close(): Promise<void> {
    if (this.closing !== undefined) return this.closing
    this.patch({ phase: 'closing', writable: false, error: undefined, issue: undefined })
    this.detach()
    this.closing = (async () => {
      // Even a refused or lost creation response may leave an allocation to close.
      await this.creation
      valueOf(await this.remote.close(this.sessionId, this.id))
      this.detach()
      this.patch({ phase: 'closed', writable: false })
    })().catch((error: unknown) => { this.closing = undefined; this.fail(error); throw error })
    return this.closing
  }

  /**
   * Stop Client work on plugin unload without closing Host terminals.
   * @returns after active and previously detached stream iterators have closed.
   */
  async dispose(): Promise<void> {
    this.mounted = false
    this.lifetime.abort()
    this.detach()
    await Promise.all(this.detaching)
  }

  private detach(): void {
    const previous = this.stream
    this.stream = undefined
    this.attachmentId = undefined
    this.pendingRender?.resolve()
    this.pendingRender = undefined
    if (previous !== undefined) {
      const cleanup = previous.dispose().finally(() => { this.detaching.delete(cleanup) })
      this.detaching.add(cleanup)
    }
  }

  private async consume(stream: RemoteStream<TerminalFrame>): Promise<void> {
    let generation = 0
    let sequence = 0
    try {
      for await (const item of stream) {
        if (this.stream !== stream) return
        const frame = item.value
        if (generation !== item.generation) {
          if (frame.type !== 'snapshot') throw new TerminalViewError('invalidOutput', 'Terminal output generation is missing its screen snapshot')
          generation = item.generation
          sequence = frame.sequence
          item.accept()
        } else if (frame.type === 'output') {
          if (frame.sequence !== sequence + 1) throw new TerminalViewError('invalidOutput', 'Terminal output sequence has a gap')
          sequence = frame.sequence
        } else if (frame.type === 'snapshot') throw new TerminalViewError('invalidOutput', 'Unexpected terminal screen snapshot')
        if (frame.type !== 'output') {
          this.patch({ info: frame.info, title: frame.info.title, phase: 'connected', writable: frame.info.state === 'running' && frame.info.controllerId === this.attachmentId })
        }
        if (frame.type !== 'state') {
          const revision = ++this.revision
          await new Promise<void>((resolve) => {
            this.pendingRender = { revision, resolve }
            const aborted = (): void => { this.acknowledge(revision) }
            item.signal.addEventListener('abort', aborted, { once: true })
            this.pendingRender.resolve = () => { item.signal.removeEventListener('abort', aborted); resolve() }
            this.patch({ render: { revision, frame } })
            if (item.signal.aborted) aborted()
          })
        }
      }
    } catch (error) {
      if (this.stream === stream) {
        if (this.state.getSnapshot().info?.state === 'exited') this.patch({ phase: 'closed', writable: false })
        else this.fail(error)
      }
    }
  }

  private patch(patch: Partial<TerminalViewState>): void {
    if (this.lifetime.signal.aborted) return
    this.state.set({ ...this.state.getSnapshot(), ...patch })
  }

  private fail(error: unknown): void {
    const failure = remoteErrorOf(error)
    if (failure?.code === 'terminal/control-unavailable') {
      this.patch({ writable: false, error: undefined, issue: undefined })
      return
    }
    const issue = issueOf(failure)
    this.patch({ phase: error instanceof RemoteStreamCarrierError ? 'disconnected' : 'failed', writable: false, issue, choosingShell: false, error: error instanceof Error ? error.message : String(error) })
  }
}

/**
 * The translated issue a failed terminal request shows in place of its raw message, or undefined to show the message.
 * @param failure - the request's Remote error, when it carried one.
 * @returns the issue key.
 */
function issueOf(failure: ReturnType<typeof remoteErrorOf>): TerminalViewIssue | undefined {
  if (failure?.code === 'terminal/view') return failure.details.issue
  // Session-domain codes the Host's Session resolution raises; this face does not compose their detail types.
  const code: string | undefined = failure?.code
  switch (code) {
    case 'terminal/limit-reached': return 'terminalLimit'
    case 'terminal/unavailable': return 'missingTerminal'
    case 'workspace/no-local-directory': return 'noLocalFolder'
    case 'session/agent-busy': return 'runsElsewhere'
    default: return undefined
  }
}

function valueOf<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw result.error
  return result.value
}
