/**
 * What the report and block dialogs show, the people the account blocked, and the calls behind both.
 * @module
 */
import { createSnapshotStore } from '@aeven/client-store'
import type { AevenReader } from '@aeven/client-ui-auth-aeven'
import type { ReportTarget, SafetyPerson } from '@aeven/client-ui-primitives'
import { pictureData } from './picture-data.ts'

/** The reasons a report gives, in the order the dialog lists them. */
export const REPORT_REASONS = ['sexual', 'violence', 'hate', 'harassment', 'rights', 'other'] as const

/** One reason of {@link REPORT_REASONS}. */
export type ReportReason = (typeof REPORT_REASONS)[number]

/** Longest note the API takes. */
export const NOTE_CHARS = 1000

/** Longest excerpt the API takes. */
const EXCERPT_CHARS = 4000

/** Most pictures the API takes. */
const PICTURES = 4

/** Where the account's blocked people are kept between starts, so their messages stay hidden before the list is read. */
const KEPT = 'aeven.blocked:'

/** A person the account blocked. */
export interface BlockedPerson {
  readonly userId: string
  readonly name: string
}

/** Why a call did not go through. */
export type SafetyFailure = 'report-limit' | 'block-limit' | 'failed'

/** The dialog on show. */
export type SafetyDialog =
  | { readonly kind: 'report'; readonly target: ReportTarget }
  | { readonly kind: 'reported' }
  | { readonly kind: 'block'; readonly person: SafetyPerson; readonly onBlocked?: (() => void) | undefined }
  | { readonly kind: 'blocked'; readonly name: string }

/** Why the last call did not go through, in the code the API answered with. */
function failureOf(error: unknown): SafetyFailure {
  const code = error instanceof Error ? error.message : ''
  return code === 'report-limit' || code === 'block-limit' ? code : 'failed'
}

/** The blocked people of an API answer or of the kept copy; entries without an id or a name are left out. */
function peopleOf(value: unknown): readonly BlockedPerson[] {
  const rows = typeof value === 'object' && value !== null && 'blocks' in value ? value.blocks : undefined
  if (!Array.isArray(rows)) return []
  return rows.flatMap((row: unknown): BlockedPerson[] => {
    if (typeof row !== 'object' || row === null || !('userId' in row) || typeof row.userId !== 'string') return []
    return [{ userId: row.userId, name: 'name' in row && typeof row.name === 'string' ? row.name : row.userId }]
  })
}

/** The reader's calls this needs. */
export type SafetyReader = Pick<AevenReader, 'userId' | 'safety' | 'onNotifications'>

/** One signed-in account's reports and blocks. */
export class SafetyDesk {
  /** The dialog on show; null while none is. */
  readonly dialog = createSnapshotStore<SafetyDialog | null>(null)
  /** Why the last call did not go through; null once the reader closed the message. */
  readonly failure = createSnapshotStore<SafetyFailure | null>(null)
  /** Whether a report or a block is being sent. */
  readonly busy = createSnapshotStore(false)
  /** The people the account blocked, newest first. */
  readonly people = createSnapshotStore<readonly BlockedPerson[]>([])
  private readonly reader: SafetyReader
  /** Calls started, and the newest whose list was taken: an older answer arriving later is dropped. */
  private started = 0
  private taken = 0

  /**
   * @param reader - the signed-in reader.
   */
  constructor(reader: SafetyReader) {
    this.reader = reader
    const kept = localStorage.getItem(KEPT + reader.userId)
    if (kept === null) return
    try {
      this.people.set(peopleOf(JSON.parse(kept)))
    } catch {
      // A damaged copy holds no list; the one the API answers with replaces it.
    }
  }

  /**
   * Keep the blocked people current: read them now, when the account's socket reports a change made on any device,
   * and when the app returns to the front, where such a report may have been missed.
   * @returns the disposer.
   */
  follow(): () => void {
    const read = (): void => { void this.refresh() }
    const shown = (): void => { if (document.visibilityState === 'visible') read() }
    const stop = this.reader.onNotifications(read)
    document.addEventListener('visibilitychange', shown)
    read()
    return () => {
      stop()
      document.removeEventListener('visibilitychange', shown)
    }
  }

  /** Read the blocked people; the list stays as it is when the API does not answer. */
  async refresh(): Promise<void> {
    try {
      await this.list('/blocks')
    } catch {
      // Offline, or the API is away: the next change, start or return to the front reads again.
    }
  }

  /**
   * Send the report on show.
   * @param reason - the chosen reason.
   * @param note - the reader's note; empty sends none.
   */
  async report(reason: ReportReason, note: string): Promise<void> {
    const shown = this.dialog.getSnapshot()
    if (shown?.kind !== 'report' || this.busy.getSnapshot()) return
    const { kind, subject, excerpt, pictures = [] } = shown.target
    await this.run(async () => {
      const read = (await Promise.all(pictures.slice(0, PICTURES).map(pictureData))).filter(picture => picture !== undefined)
      await this.reader.safety('/reports', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          reason,
          subject,
          ...note.trim() === '' ? {} : { note: note.trim() },
          ...excerpt === undefined || excerpt === '' ? {} : { excerpt: excerpt.slice(0, EXCERPT_CHARS) },
          ...read.length === 0 ? {} : { pictures: read },
        }),
      })
      this.dialog.set({ kind: 'reported' })
    })
  }

  /** Block the person the dialog asks about. */
  async block(): Promise<void> {
    const shown = this.dialog.getSnapshot()
    if (shown?.kind !== 'block' || this.busy.getSnapshot()) return
    const { person, onBlocked } = shown
    await this.run(async () => {
      await this.list('/blocks', {
        method: 'POST', body: JSON.stringify('userId' in person ? { userId: person.userId } : { offerId: person.offerId }),
      })
      this.dialog.set({ kind: 'blocked', name: person.name })
      onBlocked?.()
    })
  }

  /**
   * Unblock a person.
   * @param userId - the person's account.
   */
  async unblock(userId: string): Promise<void> {
    if (this.busy.getSnapshot()) return
    await this.run(() => this.list(`/blocks/${encodeURIComponent(userId)}`, { method: 'DELETE' }))
  }

  /** Call one of the block routes and take the list it answers with. */
  private async list(route: '/blocks' | `/blocks/${string}`, init?: RequestInit): Promise<void> {
    this.started += 1
    const call = this.started
    const answer = await this.reader.safety<unknown>(route, init)
    if (call < this.taken) return
    this.taken = call
    const people = peopleOf(answer)
    this.people.set(people)
    localStorage.setItem(KEPT + this.reader.userId, JSON.stringify({ blocks: people }))
  }

  /** Run one call the reader waits for, and keep why it failed. */
  private async run(call: () => Promise<void>): Promise<void> {
    this.busy.set(true)
    try {
      await call()
    } catch (error) {
      this.failure.set(failureOf(error))
    } finally {
      this.busy.set(false)
    }
  }
}
