/**
 * Joining a shared workspace or chat from an invitation: the one a mail link opened the app with, one a tapped
 * notification names, or one accepted in Notifications. It accepts the invitation, waits for the project's key when no
 * member's device gave it yet, and opens the workspace or the chat.
 * @module
 */

import { createSnapshotStore } from '@aeven/client-store'
import type { Invitation, InvitationProjectKind, OpenInvitation } from '@aeven/client-ui-auth-aeven'

/** Why an invitation could not be accepted. */
export type InvitationFailure = 'locked' | 'failed'

/** Who invited the reader, as the dialog draws them. */
export type InvitationSender = OpenInvitation['from']

/** What the dialog shows. */
export type InvitationState =
  /** The invitation is read or accepted, or its project opens; the title is known once it was read. */
  | { readonly kind: 'joining'; readonly title?: string }
  /** The reader decides, after tapping a notification. */
  | { readonly kind: 'review'; readonly invitation: OpenInvitation }
  /** The reader joined, and the content comes once a member's device gives this account the project's key. */
  | { readonly kind: 'waiting'; readonly projectKind: InvitationProjectKind; readonly title: string; readonly from: InvitationSender }
  /** The invitation is for another address than the reader's. */
  | { readonly kind: 'other-account'; readonly invitation: OpenInvitation; readonly email?: string }
  /** The invitation was answered or taken back, or never existed. */
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed'; readonly failure: InvitationFailure }

/** A shared project the reader is a member of, as far as opening it needs. */
export interface JoinedProject {
  readonly projectId: string
  readonly title: string
  readonly kind: InvitationProjectKind
  /** The reader's workspace of the project, null until it is linked. */
  readonly linkedWorkspaceId: string | null
  /** The shared chat of a project that shares one, null until it arrived. */
  readonly sessionId: string | null
  /** Whether the project's key is here. */
  readonly syncing: boolean
  readonly members: readonly { readonly name: string; readonly role: string; readonly imageUrl?: string }[]
}

/** What joining reads and calls. */
export interface InvitationHost {
  /** Read an invitation, or undefined when none has the id; rejects when the API cannot be reached. */
  read: (offerId: string) => Promise<Invitation | undefined>
  /** The reader's address, or undefined for an account without one. */
  email: () => string | undefined
  /** Accept an invitation; answers why not, or undefined once the reader is a member. */
  accept: (offerId: string) => Promise<InvitationFailure | undefined>
  /** Decline an invitation; answers whether it was declined. */
  decline: (offerId: string) => Promise<boolean>
  /** The reader's shared projects, or undefined when they could not be read. */
  projects: () => Promise<readonly JoinedProject[] | undefined>
  /**
   * Open a project's workspace or chat.
   * @returns false while the page does not list it yet.
   */
  open: (project: JoinedProject) => boolean
  /** Follow changes to the reader's projects, workspaces and chats; returns the disposer. */
  follow: (listener: () => void) => () => void
  /** Sign the reader out and return to the invitation. */
  switchAccount: (offerId: string) => void
}

/** Waits of {@link InvitationJoin}, in milliseconds. */
export interface InvitationWaits {
  /** Pause between accepts while this Host is still connecting the account's sync, as right after a sign-in. */
  readonly retryMs: number
  /** How long such accepts are repeated before the reader is told to turn Sync on. */
  readonly lockedMs: number
  /** How long a member's device gets to give the key before the dialog says the reader waits for one. */
  readonly keyMs: number
}

const WAITS: InvitationWaits = { retryMs: 1_000, lockedMs: 15_000, keyMs: 4_000 }

/** The joined project the dialog waits for. */
interface Arrival {
  readonly projectId: string
  /** Who invited the reader; absent when only the project is known, whose owner is named instead. */
  readonly from?: string
}

/** One invitation at a time, from its link or notification to the open workspace or chat. */
export class InvitationJoin {
  /** What the dialog shows; null while it is closed. */
  readonly state = createSnapshotStore<InvitationState | null>(null)
  /** Raised by every new invitation and by closing, so an earlier one's answers no longer show. */
  private run = 0
  private stopFollowing: (() => void) | undefined
  /** Repeats what the failed state stopped. */
  private again: (() => void) | undefined

  /**
   * @param host - the calls joining makes.
   * @param waits - its waits.
   */
  constructor(private readonly host: InvitationHost, private readonly waits: InvitationWaits = WAITS) {}

  /**
   * Take an invitation up.
   * @param offerId - its id.
   * @param review - ask the reader before accepting, as for one a notification names; a mail link is followed to join.
   */
  async open(offerId: string, review: boolean): Promise<void> {
    const run = this.begin(() => { void this.open(offerId, review) })
    this.state.set({ kind: 'joining' })
    const invitation = await this.host.read(offerId).catch(() => null)
    if (run !== this.run) return
    if (invitation === null) this.state.set({ kind: 'failed', failure: 'failed' })
    else if (invitation === undefined) this.state.set({ kind: 'gone' })
    else if (invitation.status !== 'pending') await this.answered(run, invitation.projectId)
    else if (this.host.email()?.trim().toLowerCase() !== invitation.email) {
      const email = this.host.email()
      this.state.set({ kind: 'other-account', invitation, ...email === undefined ? {} : { email } })
    } else if (review) this.state.set({ kind: 'review', invitation })
    else await this.join(run, invitation)
  }

  /** Accept the invitation the reader reviewed. */
  accept(): void {
    const shown = this.state.getSnapshot()
    if (shown?.kind !== 'review') return
    const { invitation } = shown
    void this.join(this.begin(() => { void this.open(invitation.offerId, false) }), invitation)
  }

  /** Decline the invitation the reader reviewed. */
  decline(): void {
    const shown = this.state.getSnapshot()
    if (shown?.kind !== 'review') return
    const run = this.run
    void this.host.decline(shown.invitation.offerId).then((declined) => {
      if (run !== this.run) return
      if (declined) this.close()
      else this.state.set({ kind: 'failed', failure: 'failed' })
    })
  }

  /** Sign out to take the invitation up with the account it is for. */
  switchAccount(): void {
    const shown = this.state.getSnapshot()
    if (shown?.kind === 'other-account') this.host.switchAccount(shown.invitation.offerId)
  }

  /** Try once more what failed. */
  retry(): void {
    this.again?.()
  }

  /** Close the dialog. A project still on its way then shows in the sidebar when it arrives, without opening. */
  close(): void {
    this.begin(undefined)
    this.state.set(null)
  }

  /**
   * Open a project the reader just became a member of, as after accepting in Notifications.
   * @param projectId - the project.
   * @param title - its title.
   * @param from - who invited the reader.
   */
  async arrive(projectId: string, title: string, from: string): Promise<void> {
    const run = this.begin(() => { void this.arrive(projectId, title, from) })
    this.state.set({ kind: 'joining', title })
    await this.follow(run, { projectId, from })
  }

  /** Start a new invitation, ending the one before. */
  private begin(again: (() => void) | undefined): number {
    this.stopFollowing?.()
    this.stopFollowing = undefined
    this.again = again
    return ++this.run
  }

  /** Accept an invitation and open what it gives. */
  private async join(run: number, invitation: OpenInvitation): Promise<void> {
    this.state.set({ kind: 'joining', title: invitation.title })
    const deadline = Date.now() + this.waits.lockedMs
    let failure = await this.host.accept(invitation.offerId)
    while (failure === 'locked' && run === this.run && Date.now() < deadline) {
      await new Promise((resolve) => { setTimeout(resolve, this.waits.retryMs) })
      if (run !== this.run) return
      failure = await this.host.accept(invitation.offerId)
    }
    if (run !== this.run) return
    if (failure === undefined) {
      await this.follow(run, { projectId: invitation.projectId, from: invitation.from.name })
      return
    }
    // Another page or device may have answered it meanwhile.
    const now = failure === 'locked' ? undefined : await this.host.read(invitation.offerId).catch(() => undefined)
    if (run !== this.run) return
    if (now !== undefined && now.status !== 'pending') await this.answered(run, now.projectId)
    else this.state.set({ kind: 'failed', failure })
  }

  /** Open an invitation's project when the reader is in it, and say the invitation is closed otherwise. */
  private async answered(run: number, projectId: string): Promise<void> {
    const projects = await this.host.projects()
    if (run !== this.run) return
    if (projects === undefined) this.state.set({ kind: 'failed', failure: 'failed' })
    else if (projects.some(project => project.projectId === projectId)) await this.follow(run, { projectId })
    else this.state.set({ kind: 'gone' })
  }

  /** Open a project as soon as its key is here and the page lists it, reading the projects again at every change. */
  private async follow(run: number, arrival: Arrival): Promise<void> {
    // Set by the timer itself: the clock may still read a moment earlier when the timer fires, and nothing checks again after it.
    let waitedLongEnough = false
    let reading = false
    // Counts the changes told and those the last read covers, so a change during a read leads to another.
    let told = 0
    let read = 0
    const check = async (): Promise<void> => {
      told++
      if (reading) return
      reading = true
      do {
        read = told
        const projects = await this.host.projects()
        if (run !== this.run) return
        const project = projects?.find(entry => entry.projectId === arrival.projectId)
        if (projects === undefined && waitedLongEnough) {
          this.stopFollowing?.()
          this.state.set({ kind: 'failed', failure: 'failed' })
          return
        }
        if (project === undefined) continue
        if (project.syncing) {
          if (this.host.open(project)) {
            this.close()
            return
          }
          this.state.set({ kind: 'joining', title: project.title })
        } else if (waitedLongEnough) {
          const member = project.members.find(({ name }) => name === arrival.from) ?? project.members.find(({ role }) => role === 'owner')
          const from = { name: arrival.from ?? member?.name ?? '', ...member?.imageUrl === undefined ? {} : { imageUrl: member.imageUrl } }
          this.state.set({ kind: 'waiting', projectKind: project.kind, title: project.title, from })
        }
      } while (read !== told)
      reading = false
    }
    const listen = this.host.follow(() => { void check() })
    const timer = setTimeout(() => {
      waitedLongEnough = true
      void check()
    }, this.waits.keyMs)
    this.stopFollowing = () => {
      listen()
      clearTimeout(timer)
    }
    await check()
  }
}
