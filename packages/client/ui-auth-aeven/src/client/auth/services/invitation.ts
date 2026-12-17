/**
 * The invitation a mail link names, `/invite/<offer id>`: who invites whom to what, read without a session so the
 * sign-in screens can say it, and remembered as the place a sign-in returns to.
 * @module
 */

import { apiUrl, pictureUrl } from './config.ts'
import { AevenApiError } from './errors.ts'
import { INVITE_ROUTE, invitationOf, isAuthRoute } from './routes.ts'
import { storage } from './session.ts'

/** What an invitation is to. */
export type InvitationProjectKind = 'workspace' | 'chat'

/** An invitation nobody has answered yet. */
export interface OpenInvitation {
  readonly offerId: string
  readonly status: 'pending'
  readonly projectId: string
  readonly projectKind: InvitationProjectKind
  /** The workspace's or the chat's title. */
  readonly title: string
  /** The member who sent it, with the absolute URL of their picture when they have one. */
  readonly from: { readonly name: string; readonly imageUrl?: string }
  /** The address it is for; only the account that holds it can accept. */
  readonly email: string
  /** Whether an account exists for that address. */
  readonly registered: boolean
}

/** An invitation that was answered or taken back. */
export interface SettledInvitation {
  readonly offerId: string
  readonly status: 'accepted' | 'declined' | 'cancelled'
  readonly projectId: string
  readonly projectKind: InvitationProjectKind
}

/** An invitation as anyone holding its link reads it. */
export type Invitation = OpenInvitation | SettledInvitation

/** `GET /api/invitations/:offerId`, whose picture is the stored path. */
type InvitationAnswer =
  | (Omit<OpenInvitation, 'from'> & { readonly from: { readonly name: string; readonly image: string | null } })
  | SettledInvitation

/** Longest the sign-in screens wait for the invitation before they show without it. */
const READ_TIMEOUT_MS = 4_000

/** The key the sign-in screens keep the page to return to under. */
const REFERRER_KEY = 'authReferrer'

/** The open invitation the sign-in screens of this page show, once read. */
let shown: OpenInvitation | undefined

/**
 * Read an invitation by its link's id; the API answers without a session.
 * @param offerId - the id.
 * @param signal - ends the request.
 * @returns the invitation, or undefined when none has the id.
 * @throws {AevenApiError} when the API refuses for another reason, or a network error when it cannot be reached.
 */
export async function readInvitation(offerId: string, signal?: AbortSignal): Promise<Invitation | undefined> {
  const response = await fetch(`${apiUrl()}/api/invitations/${encodeURIComponent(offerId)}`, {
    cache: 'no-store', ...signal === undefined ? {} : { signal },
  })
  if (response.status === 404 || response.status === 400) return undefined
  if (!response.ok) throw new AevenApiError('request-failed', response.status)
  const { invitation } = await response.json() as { invitation: InvitationAnswer }
  if (invitation.status !== 'pending') return invitation
  const { from: { name, image }, ...rest } = invitation
  const imageUrl = image === null ? undefined : pictureUrl(image)
  return { ...rest, from: { name, ...imageUrl === undefined ? {} : { imageUrl } } }
}

/**
 * Read the open invitation a signed-out reader followed, so the sign-in screens can name it: the one in the address, or
 * on a sign-in address the one the reader is returned to afterwards.
 * @param pathname - the address the reader is on.
 * @returns the invitation, or undefined when there is none, it is no longer open, or it could not be read in time.
 */
export async function loadSignInInvitation(pathname: string): Promise<OpenInvitation | undefined> {
  const referrer = isAuthRoute(pathname) ? storage.getItem(REFERRER_KEY) : null
  const offerId = invitationOf(pathname) ?? (referrer === null ? undefined : invitationOf(referrer.split('?')[0] ?? ''))
  if (offerId === undefined) {
    // A reader who asked for another page is returned to that page, not to an invitation they followed earlier.
    if (!isAuthRoute(pathname)) settleInvitationReturn()
    shown = undefined
    return undefined
  }
  if (shown?.offerId === offerId) return shown
  const read = await readInvitation(offerId, AbortSignal.timeout(READ_TIMEOUT_MS)).catch(() => undefined)
  shown = read?.status === 'pending' ? read : undefined
  return shown
}

/**
 * The invitation the sign-in screens show.
 * @returns it, or undefined while the reader followed none.
 */
export function signInInvitation(): OpenInvitation | undefined {
  return shown
}

/**
 * Forget an invitation kept as the page to return to: the reader is signed in and its page opens now, so a later
 * sign-in in this browser does not go back to it.
 */
export function settleInvitationReturn(): void {
  shown = undefined
  if (storage.getItem(REFERRER_KEY)?.startsWith(`${INVITE_ROUTE}/`) === true) storage.removeItem(REFERRER_KEY)
}
