/**
 * The authenticated-user seam.
 *
 * AVN subsystems read `ctx.identityUsers` to learn who is acting. They never
 * see a cookie, a bearer token, a login page, or an expiry: an authority
 * package registers a {@link UserResolver}, and this service is the whole of
 * what the rest of the harness knows about authentication.
 *
 * With no authority registered the service resolves nobody, and the request
 * fence leaves its existing behaviour untouched — a stock harness stays
 * single-user and unauthenticated without carrying an Aeven-shaped hole.
 * @module @aeven/identity-user
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { CredentialRef } from '@aeven/credentials'
import type {
  IdentityRequest, PersonProfile, ProfileSource, ProjectRole, ProjectRoleSource, Reachable, User, UserResolver,
} from './types.ts'

export type {
  IdentityRequest, PersonProfile, ProfileSource, ProjectRole, ProjectRoleSource, Reachable, UnattendedCredential, User,
  UserResolver,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Authenticated-user identity for the current request. */
    identityUsers: IdentityUsers
  }
}

/**
 * Registry of authorities, and the resolution every consumer goes through.
 */
export class IdentityUsers extends Service {
  private readonly resolvers = new Map<string, UserResolver>()
  private readonly callers = new AsyncLocalStorage<User>()
  private readonly projectRoles = new Set<ProjectRoleSource>()
  private readonly profiles = new Set<ProfileSource>()

  /** @param ctx - the providing plugin's context. */
  constructor(ctx: Context) {
    super(ctx, 'identityUsers')
  }

  /**
   * Register one authority.
   * @param resolver - the authority to add.
   * @returns the disposer removing it.
   */
  registerResolver(resolver: UserResolver): () => void {
    if (this.resolvers.has(resolver.id)) {
      throw new Error(`identity-user: a resolver named ${JSON.stringify(resolver.id)} is already registered`)
    }
    this.resolvers.set(resolver.id, resolver)
    return () => { this.resolvers.delete(resolver.id) }
  }

  /** Whether any authority is registered; false leaves requests unauthenticated. */
  get enforcing(): boolean {
    return this.resolvers.size > 0
  }

  /**
   * Identify the caller through the registered authorities.
   *
   * The first authority that recognizes the credential answers. Order is
   * registration order, which a composition controls by the order it mounts
   * them; nothing here ranks authorities, because a deployment with two that
   * disagree about one credential has a composition problem, not a resolution
   * problem.
   * @param request - the credential-bearing headers.
   * @returns the authenticated user, or undefined when none recognized it.
   */
  resolve(request: IdentityRequest): User | undefined {
    for (const resolver of this.resolvers.values()) {
      const user = resolver.resolve(request)
      if (user !== undefined) return user
    }
    return undefined
  }

  /**
   * Run one admitted request's work with its caller as the acting user.
   * @param request - the credential-bearing headers the request fence admitted.
   * @param work - the request's dispatch; everything it awaits sees the same caller.
   * @returns the work's result.
   */
  runAsCaller<T>(request: IdentityRequest, work: () => T): T {
    const user = this.resolve(request)
    return user === undefined ? work() : this.callers.run(user, work)
  }

  /**
   * Run work with an already-identified user as the acting user, for a
   * connection that authenticated once and dispatches later, such as a
   * WebSocket whose credential was presented only at its upgrade.
   * @param user - the user the connection authenticated, or undefined when it authenticated nobody.
   * @param work - the dispatch; everything it awaits sees the same caller.
   * @returns the work's result.
   */
  runAs<T>(user: User | undefined, work: () => T): T {
    return user === undefined ? work() : this.callers.run(user, work)
  }

  /**
   * The caller of the request whose dispatch is running, for subsystems that must attribute durable
   * state to a person, such as the owner of a session it creates.
   * @returns the acting user, or undefined outside an identified request.
   */
  actingUser(): User | undefined {
    return this.callers.getStore()
  }

  /**
   * Whether a caller may reach state that belongs to one account, such as a session.
   *
   * With no authority registered the harness authenticates nobody and every
   * caller may. Otherwise only the owner may: one Host serves several signed-in
   * accounts at once, and state that records no owner belongs to no signed-in
   * user, so no caller reaches it.
   * @param owner - account id the state belongs to, when recorded.
   * @param caller - the caller, captured where its request was admitted; defaults to the acting user.
   * @returns true when the caller may reach the state.
   */
  mayAccess(owner: string | undefined, caller: User | undefined = this.actingUser()): boolean {
    if (!this.enforcing) return true
    return caller !== undefined && owner !== undefined && owner === caller.id
  }

  /**
   * Register where shared projects' member roles come from.
   * @param source - the source to consult.
   * @returns the disposer removing it.
   */
  registerProjectRoles(source: ProjectRoleSource): () => void {
    this.projectRoles.add(source)
    return () => { this.projectRoles.delete(source) }
  }

  /**
   * The role an account holds in a shared project, as the first registered source that lists it answers.
   * @param projectId - the project's id.
   * @param userId - the account.
   * @returns the role, or undefined when no source lists the account as a member.
   */
  projectRole(projectId: string, userId: string): ProjectRole | undefined {
    for (const source of this.projectRoles) {
      const role = source.role(projectId, userId)
      if (role !== undefined) return role
    }
    return undefined
  }

  /**
   * The accounts any registered source lists as members of a shared project, such as the readers to tell each about a
   * change they may each see differently.
   * @param projectId - the project's id.
   * @returns the account ids, each once.
   */
  projectMembers(projectId: string): readonly string[] {
    return [...new Set([...this.projectRoles].flatMap(source => source.members(projectId)))]
  }

  /**
   * When a caller began reading state a shared project's members share, for state that hides the history from before
   * a member joined, such as a chat whose owner turned that history off: the time the caller joined the project, as
   * the source that lists the caller's role answers.
   * @param state - the state's owner and project.
   * @param caller - the caller, captured where its request was admitted; defaults to the acting user.
   * @returns the join time in epoch milliseconds, or undefined when the caller reads the whole history: no authority
   *   is registered, the state is not shared, the caller recorded it or owns the project, or no source knows when the
   *   caller joined.
   */
  historyStart(state: Reachable, caller: User | undefined = this.actingUser()): number | undefined {
    if (!this.enforcing || state.project === undefined || caller === undefined || state.owner === caller.id) return undefined
    for (const source of this.projectRoles) {
      const role = source.role(state.project, caller.id)
      if (role === undefined) continue
      return role === 'owner' ? undefined : source.joinedAt(state.project, caller.id)
    }
    return undefined
  }

  /**
   * Register where other accounts' profiles come from.
   * @param source - the source to consult.
   * @returns the disposer removing it.
   */
  registerProfiles(source: ProfileSource): () => void {
    this.profiles.add(source)
    return () => { this.profiles.delete(source) }
  }

  /**
   * How an account presents itself, as the first registered source that knows it answers.
   * @param userId - the account.
   * @returns its profile, or undefined when no source knows it.
   */
  profileOf(userId: string): PersonProfile | undefined {
    for (const source of this.profiles) {
      const profile = source.profile(userId)
      if (profile !== undefined) return profile
    }
    return undefined
  }

  /**
   * Whether a caller may reach state that one account owns or a shared project's members share, such as a session, to
   * read it or write to it.
   *
   * With no authority registered every caller may. State a shared project shares is reached only through the
   * caller's role in that project, its creator included, so removing a member removes their reach; every role reaches
   * it. Other state is reached as {@link mayAccess} decides, by its owner.
   * @param state - the state's owner and project.
   * @param caller - the caller, captured where its request was admitted; defaults to the acting user.
   * @returns true when the caller may.
   */
  mayReach(state: Reachable, caller: User | undefined = this.actingUser()): boolean {
    if (!this.enforcing) return true
    if (state.project === undefined) return this.mayAccess(state.owner, caller)
    return caller !== undefined && this.projectRole(state.project, caller.id) !== undefined
  }

  /**
   * Whether a caller may manage state that one account owns or a shared project's members share, such as removing
   * another member's message from a shared chat.
   *
   * With no authority registered every caller may. State a shared project shares is managed by the project's owner
   * or an admin; other state by its owner, as {@link mayAccess} decides.
   * @param state - the state's owner and project.
   * @param caller - the caller, captured where its request was admitted; defaults to the acting user.
   * @returns true when the caller may.
   */
  mayManage(state: Reachable, caller: User | undefined = this.actingUser()): boolean {
    if (!this.enforcing) return true
    if (state.project === undefined) return this.mayAccess(state.owner, caller)
    const role = caller === undefined ? undefined : this.projectRole(state.project, caller.id)
    return role === 'owner' || role === 'admin'
  }

  /**
   * The credential reference the resolver that recognizes this request named.
   *
   * Answers which reference the presented credential opens, so a caller that
   * must present the same credential elsewhere does not have to guess a name
   * from the authority's id. Resolution happens exactly once per request, which
   * is why this identifies rather than asking the authority again.
   * @param request - the credential-bearing headers.
   * @returns the reference, or undefined when nobody recognized the request or
   * the authority declared none.
   */
  credentialRefFor(request: IdentityRequest): CredentialRef | undefined {
    for (const resolver of this.resolvers.values()) {
      if (resolver.resolve(request) !== undefined) return resolver.credentialRef
    }
    return undefined
  }

  /**
   * The long-lived credential a request carries for its user, read by the resolver that recognizes the request.
   * @param request - the credential-bearing headers.
   * @param user - the user the request was identified as.
   * @returns the reference and value to store for the user, or undefined when the recognizing authority declares no
   * {@link UserResolver.unattendedCredential} or the request carries none for this user.
   */
  unattendedCredentialFor(request: IdentityRequest, user: User): { ref: CredentialRef; value: string } | undefined {
    for (const resolver of this.resolvers.values()) {
      if (resolver.resolve(request)?.id !== user.id) continue
      const credential = resolver.unattendedCredential
      const value = credential?.read(request, user)
      return credential === undefined || value === undefined ? undefined : { ref: credential.ref, value }
    }
    return undefined
  }

  /**
   * The credential references every registered authority names, once each.
   * @returns the references, for a caller that hands a signed-in user's session credentials to another device.
   */
  credentialRefs(): CredentialRef[] {
    const refs = new Set<CredentialRef>()
    for (const resolver of this.resolvers.values()) if (resolver.credentialRef !== undefined) refs.add(resolver.credentialRef)
    return [...refs]
  }
}

export default IdentityUsers
