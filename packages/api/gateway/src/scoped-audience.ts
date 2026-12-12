/**
 * Which accounts' Clients an Agent-scoped Remote event reaches.
 */
import type { RemoteEventAudience } from './types.ts'

/** The Session fields that decide a scoped event's audience. */
export interface AudienceSession {
  /** The account the Session's turn acts for (`Session.actor`). */
  actor(): string | undefined
  /** The Session's header; `project` names the shared project whose members share the Session. */
  readonly header: { readonly project?: string }
}

/**
 * The scoped waterfalls every member of a shared project's chat may answer, each with the test its request must
 * pass. An approval to act through the turn member's connected account (`allowSessionCoverage: 'account'`), such as
 * sending from their mailbox, stays with that member.
 */
const MEMBERS_ANSWER = new Map<string, (request: Readonly<Record<string, unknown>>) => boolean>([
  ['approval/request', request => request.allowSessionCoverage !== 'account'],
  ['user-questions/request', () => true],
])

/**
 * The audience of an Agent-scoped Remote event: every member of the Session's shared project for the approvals and
 * questions {@link MEMBERS_ANSWER} lists, otherwise the account the turn acts for. The first Client to answer wins
 * and the others are withdrawn.
 * @param event - the waterfall's name.
 * @param request - the request as JSON, without its Agent and signal.
 * @param session - the Agent's Session, or undefined when it is not open on this Host.
 * @param fallbackOwner - the account to use when `session` is undefined or names none.
 * @returns the accounts whose Clients receive the event.
 */
export function scopedEventAudience(
  event: string,
  request: Readonly<Record<string, unknown>>,
  session: AudienceSession | undefined,
  fallbackOwner: string | undefined,
): RemoteEventAudience {
  const owner = session?.actor() ?? fallbackOwner
  const project = session?.header.project
  return project !== undefined && MEMBERS_ANSWER.get(event)?.(request) === true ? { owner, project } : { owner }
}
