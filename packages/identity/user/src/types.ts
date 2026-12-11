/**
 * Vocabulary for the authenticated-user seam.
 * @module @aeven/identity-user/types
 */

import type { CredentialRef } from '@aeven/credentials'

/**
 * One authenticated person, as the resolving authority reports them.
 *
 * Only `id` is guaranteed: it is what a subsystem keys work on, and the only
 * field an authority must be able to produce. Everything else is presentation
 * an authority may or may not hold, so a consumer that needs a display name
 * must handle its absence rather than assume the profile was fetched.
 */
export interface User {
  /** Stable identifier from the authenticating authority. */
  readonly id: string
  readonly email?: string
  readonly displayName?: string
  readonly avatarUrl?: string
}

/**
 * The facts an authority is given to identify the caller.
 *
 * Headers only, because that is what both AVN transports have in common: an
 * HTTP request carries the credential in `authorization`, and a WebSocket
 * upgrade carries it in `cookie`. Nothing here is decoded — an authority reads
 * whichever it recognizes.
 */
export interface IdentityRequest {
  readonly headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>
}

/**
 * An authority that turns a request's credential into the person who made it.
 *
 * Resolution is synchronous by contract. AVN consults it inside the request
 * fence that already runs for every HTTP request and every WebSocket upgrade,
 * and that fence answers before dispatch; an authority that must call out to a
 * network service cannot be consulted there.
 */
export interface UserResolver {
  /** Registry key, so a composition naming one authority selects it. */
  readonly id: string
  /**
   * Identify the caller.
   * @param request - the credential-bearing headers.
   * @returns the authenticated user, or undefined when the credential is
   * absent, malformed, or expired. The reason is deliberately not reported:
   * AVN answers 401 either way, and distinguishing them for a caller that
   * failed to authenticate describes the credential to whoever supplied it.
   */
  resolve(request: IdentityRequest): User | undefined
  /**
   * The credential reference this authority's credential answers to, when
   * something in this process must present it a second time.
   *
   * Absent for an authority whose credential is not a re-presentable secret —
   * the launch token, for instance, exists only to admit one browser and opens
   * nothing else. Present when the credential is a bearer for an upstream
   * service this process also calls on the caller's behalf, as Aeven's access
   * token is: the connection publishes it on every authenticated request, so
   * the model route holds the caller's live session instead of a copy kept
   * somewhere and left to go stale.
   *
   * Declared by the authority rather than inferred from it, because knowing
   * which reference to name is the same fact as knowing which upstream the
   * credential opens.
   */
  readonly credentialRef?: CredentialRef
  /**
   * A second, long-lived credential this authority can read from a request, for work this process does on the user's
   * behalf while none of their requests arrives, such as metering a background job after their browser has closed.
   *
   * Absent for an authority whose callers present nothing that outlives their session. The Aeven authority reads the
   * refresh-token cookie here: the access token it publishes under {@link credentialRef} expires two hours after the
   * browser last renewed it, while the refresh token is accepted by Aeven's metering and inference endpoints for its
   * whole lifetime.
   */
  readonly unattendedCredential?: UnattendedCredential
}

/**
 * How an authority exposes the long-lived credential of {@link UserResolver.unattendedCredential}.
 */
export interface UnattendedCredential {
  /** The credential reference the value is stored under, per account. */
  readonly ref: CredentialRef
  /**
   * Read the credential from a request this authority already identified.
   * @param request - the credential-bearing headers.
   * @param user - the user the request was identified as.
   * @returns the credential, or undefined when the request carries none for exactly this user.
   */
  read(request: IdentityRequest, user: User): string | undefined
}

/** A member's role in a shared project: the owner, an admin, or a member. Every role reads and writes the project. */
export type ProjectRole = 'owner' | 'admin' | 'member'

/**
 * Where the roles of shared projects' members come from, such as the member lists the Aeven API gives a Host.
 */
export interface ProjectRoleSource {
  /**
   * The role an account holds in a shared project.
   * @param projectId - the project's id.
   * @param userId - the account.
   * @returns the role, or undefined when this source does not list the account as a member of the project.
   */
  role(projectId: string, userId: string): ProjectRole | undefined
  /**
   * When an account joined a shared project: became a member, or, for its owner, shared it.
   * @param projectId - the project's id.
   * @param userId - the account.
   * @returns the time in epoch milliseconds, or undefined when this source does not know it.
   */
  joinedAt(projectId: string, userId: string): number | undefined
  /**
   * The accounts this source lists as members of a shared project, its owner included.
   * @param projectId - the project's id.
   * @returns the account ids; empty when this source lists none.
   */
  members(projectId: string): readonly string[]
}

/** The ownership facts of one piece of state a caller may reach, such as a session's header. */
export interface Reachable {
  /** Account id the state belongs to, when recorded. */
  readonly owner?: string | undefined
  /** Shared project whose members share the state, when it is shared. */
  readonly project?: string | undefined
}

/** How another account presents itself to a reader, such as a shared project's member to the other members. */
export interface PersonProfile {
  readonly displayName?: string
  /** Absolute URL of the account's picture. */
  readonly avatarUrl?: string
}

/** Where the profiles of other accounts come from, such as the member lists the Aeven API gives a Host. */
export interface ProfileSource {
  /**
   * How an account presents itself.
   * @param userId - the account.
   * @returns its profile, or undefined when this source does not know the account.
   */
  profile(userId: string): PersonProfile | undefined
}
