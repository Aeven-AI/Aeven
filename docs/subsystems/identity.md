# Authenticated User Identity

English | [中文](identity.zh.md)

The authenticated-user seam — a [capability seam](../glossary.md#capability-seam) on one `ctx.identityUsers` service: Service Definition ([avn-identity-user](../../packages/identity/user), the resolver registry), Service Providers (authorities that know a real credential), and the request fence as its Consumer. Every subsystem that needs to know who is acting reads this one service and never sees a cookie, a bearer token, or an expiry. Identity is **one optional capability**: with no authority registered the service recognizes nobody and a stock harness stays single-user and unauthenticated.

Source: [`packages/identity/user/src/types.ts`](../../packages/identity/user/src/types.ts)

## What an authority is given

An authority receives headers and nothing else, because headers are what both AVN transports have in common. An HTTP request carries its credential in `authorization`. A browser cannot set a header on a WebSocket upgrade, so the Remote stream Client offers its bearer as a subprotocol and the gateway presents it to the seam as `authorization`; an upgrade without one carries only `cookie`. Nothing is decoded for the authority — it reads whichever header it recognizes.

`User` guarantees only `id`. That is what a subsystem keys work on and the only field an authority must be able to produce; `email`, `displayName`, and `avatarUrl` are presentation an authority may or may not hold, so a consumer that wants a display name handles its absence rather than assuming a profile was fetched.

## Resolution is synchronous

`resolve` is synchronous by contract. AVN consults the seam inside the request fence that already runs for every HTTP request and every WebSocket upgrade, and that fence answers before dispatch. An authority that had to call a network service could not be consulted there, so an authority verifies locally instead. That is what keeps identifying a caller free of an outbound request, and it is the constraint that shapes every authority: the cost is a revocation window, because a credential revoked before it expires still verifies until it does.

## First match wins

`resolve` walks the registered authorities in registration order and returns the first user any of them recognizes. A composition controls precedence purely by the order it mounts them; nothing ranks authorities, because a deployment with two that disagree about one credential has a composition problem rather than a resolution problem. Registering two authorities under one id throws instead of silently replacing.

## Failure carries no reason

An authority reports a `User` or `undefined` — never why. AVN answers 401 either way, and naming the reason would describe the credential back to whoever supplied it. Consumers therefore handle one case, not three.

## What mounting an authority changes

`enforcing` reports whether any authority is registered, and the request fence reads it. With none, the fence keeps its existing behavior and the launch token still decides which browser may speak to the process. With one, the launch token is replaced: the token grants nothing the sign-in screen does not, and printing one would invite a reader to treat a URL as a credential. The Host/Origin fence still always runs — it answers whether the process will speak to the caller's page at all, which no authentication replaces.

The served index stays readable to anyone once an authority is mounted. It carries no data and it is what presents the sign-in screen; refusing it would leave a reader with nothing to sign in through. Every API route behind it demands a session.


<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxidentityusers--identityusers"></a>

### `ctx.identityUsers` — `IdentityUsers`

Registry of authorities, and the resolution every consumer goes through.

```ts cordis-catalog
/**
 * Register one authority.
 * @param resolver - the authority to add.
 * @returns the disposer removing it.
 */
registerResolver(resolver: UserResolver): () => void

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
resolve(request: IdentityRequest): User | undefined

/**
 * Run one admitted request's work with its caller as the acting user.
 * @param request - the credential-bearing headers the request fence admitted.
 * @param work - the request's dispatch; everything it awaits sees the same caller.
 * @returns the work's result.
 */
runAsCaller<T>(request: IdentityRequest, work: () => T): T

/**
 * Run work with an already-identified user as the acting user, for a
 * connection that authenticated once and dispatches later, such as a
 * WebSocket whose credential was presented only at its upgrade.
 * @param user - the user the connection authenticated, or undefined when it authenticated nobody.
 * @param work - the dispatch; everything it awaits sees the same caller.
 * @returns the work's result.
 */
runAs<T>(user: User | undefined, work: () => T): T

/**
 * The caller of the request whose dispatch is running, for subsystems that must attribute durable
 * state to a person, such as the owner of a session it creates.
 * @returns the acting user, or undefined outside an identified request.
 */
actingUser(): User | undefined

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
mayAccess(owner: string | undefined, caller: User | undefined = this.actingUser()): boolean

/**
 * Register where shared projects' member roles come from.
 * @param source - the source to consult.
 * @returns the disposer removing it.
 */
registerProjectRoles(source: ProjectRoleSource): () => void

/**
 * The role an account holds in a shared project, as the first registered source that lists it answers.
 * @param projectId - the project's id.
 * @param userId - the account.
 * @returns the role, or undefined when no source lists the account as a member.
 */
projectRole(projectId: string, userId: string): ProjectRole | undefined

/**
 * The accounts any registered source lists as members of a shared project, such as the readers to tell each about a
 * change they may each see differently.
 * @param projectId - the project's id.
 * @returns the account ids, each once.
 */
projectMembers(projectId: string): readonly string[]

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
historyStart(state: Reachable, caller: User | undefined = this.actingUser()): number | undefined

/**
 * Register where other accounts' profiles come from.
 * @param source - the source to consult.
 * @returns the disposer removing it.
 */
registerProfiles(source: ProfileSource): () => void

/**
 * How an account presents itself, as the first registered source that knows it answers.
 * @param userId - the account.
 * @returns its profile, or undefined when no source knows it.
 */
profileOf(userId: string): PersonProfile | undefined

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
mayReach(state: Reachable, caller: User | undefined = this.actingUser()): boolean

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
mayManage(state: Reachable, caller: User | undefined = this.actingUser()): boolean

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
credentialRefFor(request: IdentityRequest): CredentialRef | undefined

/**
 * The long-lived credential a request carries for its user, read by the resolver that recognizes the request.
 * @param request - the credential-bearing headers.
 * @param user - the user the request was identified as.
 * @returns the reference and value to store for the user, or undefined when the recognizing authority declares no
 * {@link UserResolver.unattendedCredential} or the request carries none for this user.
 */
unattendedCredentialFor(request: IdentityRequest, user: User): { ref: CredentialRef; value: string } | undefined

/**
 * The credential references every registered authority names, once each.
 * @returns the references, for a caller that hands a signed-in user's session credentials to another device.
 */
credentialRefs(): CredentialRef[]
```

Types: [CredentialRef](credentials.md)

Source: [`packages/identity/user/src/index.ts`](../../packages/identity/user/src/index.ts)
<!-- END GENERATED cordis-surface -->

## Packages

| Package | Role |
|---|---|
| [avn-identity-user](../../packages/identity/user/README.md) | Service Definition: the resolver registry, `enforcing`, and first-match `resolve` |
| [avn-identity-user-aeven](../../packages/identity/user-aeven/README.md) | Service Provider: verifies the Aeven access bearer and refresh cookie against the API's own signing secrets |
| [avn-client-ui-auth-aeven](../../packages/client/ui-auth-aeven/README.md) | The browser surface that establishes the session an authority then recognizes |
| [avn-client-ui-account-aeven](../../packages/client/ui-account-aeven/README.md) | The account menu showing the reader an authority restored |

## Related

- [HTTP server](web-server.md) — the server whose request fence consults this seam.
- [Web Client architecture](web-client.md) — the shell whose boot gates on session restore before the plugin graph.
- [User credentials](credentials.md) — the unrelated outbound seam: secrets AVN presents to providers, not callers AVN identifies.
